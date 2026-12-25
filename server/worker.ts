interface Row { id: string; rev: number; token: string; deleted: number }

interface Statement {
  bind(...values: unknown[]): Statement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
}

export interface Env {
  DB: { prepare(sql: string): Statement }
  NOTES: {
    get(key: string): Promise<{ body: ReadableStream } | null>
    put(key: string, value: ArrayBuffer): Promise<unknown>
    delete(key: string): Promise<void>
  }
  SYNC_KEY?: string
}

const maxNoteBytes = 25 * 1024 * 1024
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

async function authorized(request: Request, key: string) {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  const [given, expected] = await Promise.all([
    digest(request.headers.get('authorization') ?? ''), digest('Bearer ' + key),
  ])
  let difference = 0
  for (let i = 0; i < expected.length; i++) difference |= given[i] ^ expected[i]
  return difference === 0
}

const describe = (row: Row) => ({ id: row.id, rev: row.rev, token: row.token, deleted: Boolean(row.deleted) })

async function handle(request: Request, env: Env) {
  if (!env.SYNC_KEY || env.SYNC_KEY.length < 32) return reply(500, { error: 'SYNC_KEY must have at least 32 characters' })
  if (!await authorized(request, env.SYNC_KEY)) return reply(401, { error: 'Wrong sync key' })

  const url = new URL(request.url)
  if (url.pathname === '/api/changes' && request.method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? 0)
    if (!Number.isSafeInteger(since)) return reply(400, { error: 'Invalid cursor' })
    // Devices compare these with what they saw before, to notice a database that was reset or restored.
    const library = await env.DB.prepare('SELECT id, (SELECT COALESCE(MAX(rev), 0) FROM notes) AS rev FROM library')
      .first<{ id: string; rev: number }>()
    const { results } = await env.DB.prepare('SELECT * FROM notes WHERE rev > ? ORDER BY rev').bind(since).all<Row>()
    return reply(200, results.map(describe), { 'x-library-id': library!.id, 'x-library-rev': String(library!.rev) })
  }

  const id = url.pathname.match(/^\/api\/notes\/([^/]+)$/)?.[1]
  if (!id || !uuid.test(id)) return reply(404, { error: 'Not found' })
  const find = () => env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first<Row>()

  if (request.method === 'GET') {
    let missing = ''
    while (true) {
      const row = await find()
      if (!row || row.deleted) return reply(404, { error: 'Not found' })
      const object = await env.NOTES.get(`${id}/${row.token}`)
      if (object) return new Response(object.body, { headers: {
        'content-type': 'application/json', 'cache-control': 'no-store', 'x-note-rev': String(row.rev),
      } })
      // A write in between replaces the contents. If there was none, a restored database refers to contents that are gone.
      if (row.token === missing) return reply(410, { error: 'Contents are missing' })
      missing = row.token
    }
  }

  if (request.method !== 'PUT' && request.method !== 'DELETE') return reply(405, { error: 'Method not allowed' })
  const base = Number(url.searchParams.get('base'))
  const token = url.searchParams.get('token') ?? ''
  if (!Number.isSafeInteger(base) || !uuid.test(token)) return reply(400, { error: 'Invalid write' })

  const deleted = request.method === 'DELETE'
  const previous = await find()
  if ((previous?.rev ?? 0) !== base) return reply(409, previous ? describe(previous) : null)
  if (deleted && !previous) return reply(200, { rev: 0 })
  if (!deleted) {
    if (Number(request.headers.get('content-length')) > maxNoteBytes) return reply(413, { error: 'Note is too large' })
    const body = await request.arrayBuffer()
    if (body.byteLength > maxNoteBytes) return reply(413, { error: 'Note is too large' })
    await env.NOTES.put(`${id}/${token}`, body)
  }
  // The contents are stored first. This single statement then publishes them, but only if nobody else got in between.
  const written = await env.DB.prepare(`
    INSERT INTO notes (id, rev, token, deleted)
    SELECT ?1, (SELECT COALESCE(MAX(rev), 0) + 1 FROM notes), ?2, ?3
    WHERE COALESCE((SELECT rev FROM notes WHERE id = ?1), 0) = ?4
    ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, token = excluded.token, deleted = excluded.deleted
    RETURNING rev
  `).bind(id, token, Number(deleted), base).first<{ rev: number }>()
  if (!written) {
    if (!deleted) await env.NOTES.delete(`${id}/${token}`)
    const current = await find()
    return reply(409, current && describe(current))
  }
  // A leftover object only costs space, so failing to clean up must not fail a published write.
  if (previous && !previous.deleted) await env.NOTES.delete(`${id}/${previous.token}`).catch(() => {})
  return reply(200, written)
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      return await handle(request, env)
    } catch (error) {
      console.error(error)
      return reply(500, { error: 'Server error' })
    }
  },
}
