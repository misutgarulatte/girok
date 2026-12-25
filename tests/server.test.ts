import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import worker from '../server/worker.ts'
import type { Env } from '../server/worker.ts'

const key = 'k'.repeat(32)
let cloudflare: Miniflare
let platform: Record<string, any>
let env: Env

before(async () => {
  // Only the storage is simulated. The tests call the worker directly.
  cloudflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', compatibilityDate: '2026-12-01',
    d1Databases: ['DB'], r2Buckets: ['NOTES'] }))
  platform = await cloudflare.getBindings()
  env = { ...platform, SYNC_KEY: key } as Env
  for (const name of (await readdir('server/migrations')).sort()) {
    const migration = await readFile('server/migrations/' + name, 'utf8')
    for (const statement of migration.replace(/^--.*\n/gm, '').split(';')) {
      if (statement.trim()) await platform.DB.prepare(statement).run()
    }
  }
})
after(() => cloudflare.dispose())
beforeEach(() => platform.DB.prepare('DELETE FROM notes').run())

const request = (path: string, init: RequestInit = {}, secret = key) =>
  worker.fetch(new Request('https://girok.test' + path, { ...init, headers: { authorization: 'Bearer ' + secret } }), env)

const write = (id: string, base: number, body?: string, token = crypto.randomUUID()) =>
  request(`/api/notes/${id}?base=${base}&token=${token}`, body === undefined ? { method: 'DELETE' } : { method: 'PUT', body })
const changes = async (since = 0) => (await request('/api/changes?since=' + since)).json()

test('every request needs the sync key', async () => {
  assert.equal((await request('/api/changes', {}, 'wrong')).status, 401)
  assert.equal((await worker.fetch(new Request('https://girok.test/api/changes'), env)).status, 401)
  assert.equal((await worker.fetch(new Request('https://girok.test/api/changes', { headers: { authorization: 'Bearer ' } }),
    { ...env, SYNC_KEY: '' })).status, 500)
})

test('edits and deletions are listed once for each device', async () => {
  const id = crypto.randomUUID()
  const token = crypto.randomUUID()
  assert.deepEqual(await (await write(id, 0, 'first')).json(), { rev: 1 })
  assert.deepEqual(await (await write(id, 1, 'second', token)).json(), { rev: 2 })
  const saved = await request('/api/notes/' + id)
  assert.equal(await saved.text(), 'second')
  assert.equal(saved.headers.get('x-note-rev'), '2')
  const [change, ...rest] = await changes()
  assert.equal(rest.length, 0)
  assert.deepEqual(change, { id, rev: 2, token, deleted: false })
  assert.deepEqual(await changes(2), [])

  assert.deepEqual(await (await write(id, 2)).json(), { rev: 3 })
  assert.equal((await request('/api/notes/' + id)).status, 404)
  assert.equal((await changes(2))[0].deleted, true)
  assert.equal((await platform.NOTES.list({ prefix: id })).objects.length, 0)
})

test('the list of changes says which database it comes from and how far it goes', async () => {
  const id = crypto.randomUUID()
  await write(id, 0, 'first')
  await write(id, 1, 'second')
  const first = (await request('/api/changes?since=2')).headers
  assert.match(first.get('x-library-id')!, /^[0-9a-f]{32}$/)
  assert.equal(first.get('x-library-rev'), '2', 'also when nothing is new')
  await platform.DB.prepare('DELETE FROM notes').run()
  const second = (await request('/api/changes')).headers
  assert.equal(second.get('x-library-id'), first.get('x-library-id'))
  assert.equal(second.get('x-library-rev'), '0')
})

test('a note whose contents are gone differs from a deleted one, and can be written again', async () => {
  const id = crypto.randomUUID()
  const token = crypto.randomUUID()
  await write(id, 0, 'first', token)
  await platform.NOTES.delete(`${id}/${token}`)
  assert.equal((await request('/api/notes/' + id)).status, 410)
  await write(id, 1, 'again')
  assert.equal(await (await request('/api/notes/' + id)).text(), 'again')
  await write(id, 2)
  assert.equal((await request('/api/notes/' + id)).status, 404)
})

test('a write between looking up a note and reading it is followed', async () => {
  const id = crypto.randomUUID()
  await write(id, 0, 'first')
  let raced = false
  const NOTES = { get: async (name: string) => {
    if (!raced) {
      raced = true
      await write(id, 1, 'second')
    }
    return platform.NOTES.get(name)
  } }
  const reply = await worker.fetch(new Request('https://girok.test/api/notes/' + id,
    { headers: { authorization: 'Bearer ' + key } }), { ...env, NOTES } as Env)
  assert.equal(await reply.text(), 'second')
  assert.equal(reply.headers.get('x-note-rev'), '2')
})

test('a write based on an old revision is refused with the current one', async () => {
  const id = crypto.randomUUID()
  await write(id, 0, 'first')
  await write(id, 1, 'second')
  for (const body of ['late', undefined]) {
    const refused = await write(id, 1, body)
    assert.equal(refused.status, 409)
    assert.equal((await refused.json()).rev, 2)
  }
  assert.equal(await (await request('/api/notes/' + id)).text(), 'second')
  assert.equal(await (await write(crypto.randomUUID(), 5, 'gone')).json(), null)
})

test('simultaneous writes to one note accept exactly one', async () => {
  const id = crypto.randomUUID()
  await write(id, 0, 'first')
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    write(id, 1, String(i))))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409, 409, 409, 409])
  assert.equal((await platform.NOTES.list({ prefix: id })).objects.length, 1)
})
