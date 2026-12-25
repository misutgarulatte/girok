import type { Note } from './library.ts'

// What this device last agreed on with the server. A note that no longer matches has local edits.
// An entry whose note is gone records a deletion that the server hasn't heard about.
export interface SyncEntry {
  id: string
  rev: number
  doc: string
  folds: string
  pinned: boolean
  // Writes whose reply hasn't arrived. The server may have accepted them, so finding one there isn't a conflict.
  sent?: string[]
}

export interface SyncHost {
  entries: Map<string, SyncEntry>
  cursor(): number
  // Notes to upload, leaving out an untouched draft.
  notes(): Iterable<Note>
  get(id: string): Note | undefined
  read(json: unknown): Note
  write(note: Note): unknown
  saveCursor(rev: number): Promise<void>
  saveEntry(entry: SyncEntry): Promise<void>
  forget(id: string): Promise<void>
  // Whether a note can be replaced now, without breaking off text input.
  replaceable(id: string): boolean
  // Must update memory before its first await, so edits made meanwhile start from the new note.
  receive(note: Note, entry?: SyncEntry): Promise<void>
  drop(id: string): Promise<void>
}

interface Change { id: string; rev: number; token: string; deleted: boolean }
type Request = (path: string, init?: RequestInit) => Promise<Response>

const conflictSuffix = ' (conflicted copy)'
const maxNoteBytes = 25 * 1024 * 1024

// Unless it concerns a single note, there's no point in trying the others.
export class SyncError extends Error {
  readonly oneNote: boolean
  constructor(message: string, oneNote = false) {
    super(message)
    this.oneNote = oneNote
  }
}

// cyrb53: enough to notice that a note changed, without storing it twice.
function hash(text: string) {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

const docHashes = new WeakMap<Note['doc'], string>()
function docHash(doc: Note['doc']) {
  let value = docHashes.get(doc)
  if (value === undefined) docHashes.set(doc, value = hash(JSON.stringify(doc.toJSON())))
  return value
}

const agreed = (note: Note, rev: number): SyncEntry =>
  ({ id: note.id, rev, doc: docHash(note.doc), folds: note.foldedHeadings.join(), pinned: note.pinned })

function changed(note: Note, entry: SyncEntry | undefined) {
  return !entry || docHash(note.doc) !== entry.doc || note.foldedHeadings.join() !== entry.folds || note.pinned !== entry.pinned
}

// Combines edits made here and elsewhere since `base`. When both changed the text, `copy` keeps the other version.
export function merge(local: Note, remote: Note, base: SyncEntry | undefined): { note: Note; copy?: Note } {
  const pinned = base && local.pinned === base.pinned ? remote.pinned : local.pinned
  const localDoc = docHash(local.doc)
  const remoteDoc = docHash(remote.doc)
  if (localDoc === remoteDoc || remoteDoc === base?.doc) return { note: { ...local, pinned } }
  if (localDoc === base?.doc) return { note: { ...remote, pinned } }
  return { note: { ...local, pinned }, copy: remote }
}

export async function syncNotes(host: SyncHost, request: Request) {
  const { entries } = host

  async function call(path: string, init: RequestInit, accept: number[]) {
    let response: Response
    try {
      response = await request(path, init)
    } catch {
      throw new SyncError('The sync server can’t be reached.')
    }
    if (accept.includes(response.status)) return response
    if (response.status === 401) throw new SyncError('The sync key is wrong.')
    throw new SyncError(`The sync server had a problem (${response.status}).`)
  }

  // Returns false when the change has to wait for a later pass.
  async function reconcile(change: Change): Promise<boolean> {
    const { id } = change
    let entry = entries.get(id)
    if (entry && entry.rev >= change.rev) return true
    if (entry?.sent?.includes(change.token)) {
      if (change.deleted) await host.forget(id)
      // Which edit was accepted isn't recorded, so upload the current one again on top of it.
      else await host.saveEntry({ ...entry, rev: change.rev, doc: '', sent: undefined })
      return true
    }
    if (change.deleted) {
      const local = host.get(id)
      if (!local) await host.forget(id)
      else if (entry && !changed(local, entry)) {
        if (!host.replaceable(id)) return false
        await host.drop(id)
      }
      // Unsent edits outlive a deletion made elsewhere.
      else await host.saveEntry({ ...agreed(local, change.rev), doc: '' })
      return true
    }

    const response = await call('/api/notes/' + id, {}, [200, 404])
    // It was deleted after the list was made. The deletion is in the next list.
    if (response.status === 404) return true
    const rev = Number(response.headers.get('x-note-rev'))
    let remote: Note
    try {
      remote = host.read(await response.json())
      if (remote.id !== id) throw new Error('The server returned a different note')
    } catch (error) {
      console.error(error)
      throw new SyncError('A synced note can’t be read. This copy of Girok may need an update.', true)
    }

    entry = entries.get(id)
    const local = host.get(id)
    if (!local || (entry && !changed(local, entry))) {
      if (local && !host.replaceable(id)) return false
      await host.receive(remote, agreed(remote, rev))
      return true
    }
    const { note, copy } = merge(local, remote, entry)
    if (note.doc !== local.doc && !host.replaceable(id)) return false
    if (copy) {
      const json = copy.doc.toJSON()
      const title = json.content[0]
      const last = title.content?.at(-1)
      if (last?.type === 'text' && !last.marks) last.text += conflictSuffix
      else title.content = [...title.content ?? [], { type: 'text', text: conflictSuffix }]
      await host.receive(host.read({ ...host.write(copy) as object, id: crypto.randomUUID(), doc: json }))
    }
    // The copy was saved in the meantime, so keep whatever has been typed since.
    const latest = host.get(id)
    if (!latest) await host.saveEntry(agreed(remote, rev))
    else await host.receive(latest === local ? note : latest, agreed(remote, rev))
    return true
  }

  async function publish(id: string, init: RequestInit, note?: Note) {
    const token = crypto.randomUUID()
    const before = entries.get(id) ?? { id, rev: 0, doc: '', folds: '', pinned: false }
    await host.saveEntry({ ...before, sent: [...before.sent ?? [], token] })
    const response = await call(`/api/notes/${id}?base=${before.rev}&token=${token}`, init, [200, 409])
    const result = await response.json()
    if (response.status === 200) {
      if (note) await host.saveEntry(agreed(note, result.rev))
      else await host.forget(id)
      return true
    }
    if (result) await reconcile(result)
    // The server has no such note, for example because it was reset. Offer it as a new one.
    else await host.saveEntry({ ...before, rev: 0, doc: '', sent: undefined })
    return false
  }

  let failure: unknown
  let settled = true
  const attempt = async (action: () => Promise<boolean>) => {
    try {
      if (!await action()) settled = false
    } catch (error) {
      failure ??= error
      settled = false
      // One unreadable or oversized note shouldn't hold back the rest.
      if (error instanceof SyncError && !error.oneNote) throw error
    }
  }

  const response = await call('/api/changes?since=' + host.cursor(), {}, [200])
  const changes: Change[] = await response.json()
  for (const change of changes) await attempt(() => reconcile(change))
  if (settled && changes.length) await host.saveCursor(changes.at(-1)!.rev)

  for (const { id } of [...host.notes()]) {
    await attempt(async () => {
      const note = host.get(id)
      if (!note || !changed(note, entries.get(id))) return true
      const body = new Blob([JSON.stringify(host.write(note))])
      if (body.size > maxNoteBytes) {
        throw new SyncError(`“${note.doc.firstChild!.textContent.trim() || 'Untitled'}” is too large to sync.`, true)
      }
      return publish(id, { method: 'PUT', body }, note)
    })
  }
  for (const id of [...entries.keys()]) {
    if (!host.get(id)) await attempt(() => publish(id, { method: 'DELETE' }))
  }
  if (failure) throw failure
  return settled
}
