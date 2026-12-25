import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import worker from '../server/worker.ts'
import type { Env } from '../server/worker.ts'
import { newNote, readNote, writeNote } from '../src/library.ts'
import type { Note } from '../src/library.ts'
import { schema } from '../src/schema.ts'
import { syncNotes } from '../src/sync.ts'
import type { SyncEntry, SyncHost } from '../src/sync.ts'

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
  const migration = await readFile('server/migrations/0001_notes.sql', 'utf8')
  await platform.DB.prepare(migration.replace(/^--.*\n/gm, '')).run()
})
after(() => cloudflare.dispose())
beforeEach(() => platform.DB.prepare('DELETE FROM notes').run())

const request = (path: string, init: RequestInit = {}, secret = key) =>
  worker.fetch(new Request('https://girok.test' + path, { ...init, headers: { authorization: 'Bearer ' + secret } }), env)

function withText(note: Note, text: string): Note {
  const body = schema.nodes.paragraph.create(null, schema.text(text))
  return { ...note, modified: new Date().toISOString(), doc: schema.topNodeType.create(null, [note.doc.firstChild!, body]) }
}
const textOf = (note: Note | undefined) => note && note.doc.lastChild!.textContent
const texts = (notes: Map<string, Note>) => [...notes.values()].map(textOf).sort()

function device() {
  const notes = new Map<string, Note>()
  const entries = new Map<string, SyncEntry>()
  let cursor = 0
  const host: SyncHost = {
    entries, cursor: () => cursor,
    notes: () => notes.values(), get: id => notes.get(id),
    read: json => readNote(json as Parameters<typeof readNote>[0]), write: writeNote,
    async saveCursor(rev) { cursor = rev },
    async saveEntry(entry) { entries.set(entry.id, entry) },
    async forget(id) { entries.delete(id) },
    replaceable: () => true,
    async receive(note, entry) { notes.set(note.id, note); if (entry) entries.set(entry.id, entry) },
    async drop(id) { notes.delete(id); entries.delete(id) },
  }
  return { notes, entries, host, sync: (send = request) => syncNotes(host, send) }
}

async function shared(text = 'original') {
  const a = device(), b = device()
  const note = withText(newNote(), text)
  a.notes.set(note.id, note)
  await a.sync()
  await b.sync()
  assert.equal(textOf(b.notes.get(note.id)), text)
  return { a, b, id: note.id, note }
}

test('every request needs the sync key', async () => {
  assert.equal((await request('/api/changes', {}, 'wrong')).status, 401)
  assert.equal((await worker.fetch(new Request('https://girok.test/api/changes'), env)).status, 401)
  assert.equal((await worker.fetch(new Request('https://girok.test/api/changes', { headers: { authorization: 'Bearer ' } }),
    { ...env, SYNC_KEY: '' })).status, 500)
})

test('edits, pins, and deletions reach the other device', async () => {
  const { a, b, id } = await shared()
  b.notes.set(id, { ...withText(b.notes.get(id)!, 'edited'), pinned: true })
  await b.sync()
  await a.sync()
  assert.equal(textOf(a.notes.get(id)), 'edited')
  assert.equal(a.notes.get(id)!.pinned, true)
  a.notes.delete(id)
  await a.sync()
  await b.sync()
  assert.equal(b.notes.size, 0)
  assert.equal(a.entries.size + b.entries.size, 0)
})

test('a quiet pass sends nothing', async () => {
  const { a } = await shared()
  await a.sync()
  let calls = 0
  await a.sync((path, init) => { calls++; return request(path, init) })
  assert.equal(calls, 1)
})

test('concurrent text edits keep both versions everywhere', async () => {
  const { a, b, id } = await shared()
  a.notes.set(id, withText(a.notes.get(id)!, 'from a'))
  b.notes.set(id, withText(b.notes.get(id)!, 'from b'))
  await a.sync()
  await b.sync()
  await a.sync()
  await b.sync()
  assert.deepEqual(texts(a.notes), ['from a', 'from b'])
  assert.deepEqual(texts(b.notes), ['from a', 'from b'])
  const copy = [...a.notes.values()].find(note => note.id !== id)!
  assert.match(copy.doc.firstChild!.textContent, /conflicted copy/)
})

test('pinning on one device and editing on another combine without a copy', async () => {
  for (const pinFirst of [true, false]) {
    const { a, b, id } = await shared()
    a.notes.set(id, { ...a.notes.get(id)!, pinned: true })
    b.notes.set(id, withText(b.notes.get(id)!, 'edited'))
    const order = pinFirst ? [a, b, a, b] : [b, a, b, a]
    for (const each of order) await each.sync()
    for (const { notes } of [a, b]) {
      assert.equal(notes.get(id)!.pinned, true)
      assert.equal(textOf(notes.get(id)), 'edited')
      assert.ok(![...notes.values()].some(note => /conflicted/.test(note.doc.firstChild!.textContent)))
    }
  }
})

test('an edit survives a deletion made elsewhere, in either order', async () => {
  for (const deleteFirst of [true, false]) {
    const { a, b, id } = await shared()
    a.notes.delete(id)
    b.notes.set(id, withText(b.notes.get(id)!, 'still needed'))
    const order = deleteFirst ? [a, b, a] : [b, a, b]
    for (const each of order) await each.sync()
    assert.equal(textOf(a.notes.get(id)), 'still needed')
    assert.equal(textOf(b.notes.get(id)), 'still needed')
  }
})

test('losing the reply to an upload does not create a conflict', async () => {
  const { a, b, id } = await shared()
  const lossy = async (path: string, init?: RequestInit) => {
    const response = await request(path, init)
    if (init?.method) throw new TypeError('connection lost')
    return response
  }
  a.notes.set(id, withText(a.notes.get(id)!, 'one'))
  await assert.rejects(a.sync(lossy), /reached/)
  a.notes.set(id, withText(a.notes.get(id)!, 'two'))
  await a.sync()
  await b.sync()
  assert.deepEqual(texts(a.notes), ['two'])
  assert.deepEqual(texts(b.notes), ['two'])

  a.notes.delete(id)
  await assert.rejects(a.sync(lossy), /reached/)
  await a.sync()
  await b.sync()
  assert.equal(a.entries.size + b.notes.size, 0)
})

test('typing during an upload or a download is kept', async () => {
  const { a, b, id } = await shared()
  a.notes.set(id, withText(a.notes.get(id)!, 'first'))
  await a.sync(async (path, init) => {
    const response = await request(path, init)
    if (init?.method === 'PUT') a.notes.set(id, withText(a.notes.get(id)!, 'second'))
    return response
  })
  await a.sync()
  await b.sync()
  assert.equal(textOf(b.notes.get(id)), 'second')

  a.notes.set(id, withText(a.notes.get(id)!, 'third'))
  await a.sync()
  await b.sync(async (path, init) => {
    const response = await request(path, init)
    if (path.startsWith('/api/notes/') && !init?.method) b.notes.set(id, withText(b.notes.get(id)!, 'typed'))
    return response
  })
  assert.deepEqual(texts(b.notes), ['third', 'typed'])
})

test('a device that forgot its sync state picks up where it was', async () => {
  const { a, b, id } = await shared()
  const again = device()
  again.notes.set(id, b.notes.get(id)!)
  await again.sync()
  assert.equal(again.notes.size, 1)
  await a.sync()
  assert.equal(a.notes.size, 1)
})

test('a note being edited waits, and a later pass delivers it', async () => {
  const { a, b, id } = await shared()
  a.notes.set(id, withText(a.notes.get(id)!, 'edited'))
  await a.sync()
  b.host.replaceable = () => false
  assert.equal(await b.sync(), false)
  assert.equal(textOf(b.notes.get(id)), 'original')
  b.host.replaceable = () => true
  assert.equal(await b.sync(), true)
  assert.equal(textOf(b.notes.get(id)), 'edited')
})

test('simultaneous writes to one note accept exactly one', async () => {
  const { a, id } = await shared()
  const { rev } = a.entries.get(id)!
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    request(`/api/notes/${id}?base=${rev}&token=${crypto.randomUUID()}`, { method: 'PUT', body: String(i) })))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409, 409, 409, 409])
  assert.equal((await platform.NOTES.list({ prefix: id })).objects.length, 1)
})
