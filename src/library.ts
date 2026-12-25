import type { Node } from 'prosemirror-model'
import { schema } from './schema.ts'
import type { SyncEntry } from './sync.ts'

export interface Note { id: string; modified: string; pinned: boolean; doc: Node; foldedHeadings: number[] }

export function notePreview(node: Node): string {
  if (node.type === schema.nodes.title) return ''
  if (node.isTextblock) {
    return node.textBetween(0, node.content.size, '', leaf => leaf.type.spec.leafText?.(leaf) ?? ' ').replace(/\s+/g, ' ').trim()
  }
  for (let index = 0; index < node.childCount; index++) {
    const text = notePreview(node.child(index))
    if (text) return text
  }
  return ''
}

interface RecordData extends Omit<Note, 'doc'> {
  doc: ReturnType<Node['toJSON']>
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { editor?: { postMessage(message: unknown): void } } }
  }
}

export function newNote(): Note {
  return { id: crypto.randomUUID(), modified: new Date().toISOString(), pinned: false,
    doc: schema.topNodeType.createAndFill()!, foldedHeadings: [] }
}

export function readNoteDocument(json: ReturnType<Node['toJSON']>) {
  const doc = schema.nodeFromJSON(json)
  if (doc.type !== schema.topNodeType) throw new Error('Invalid saved document')
  doc.check()
  return doc
}

export const writeNote = (note: Note): RecordData => ({ ...note, doc: note.doc.toJSON() })
export function readNote({ id, modified, pinned, doc, foldedHeadings }: RecordData): Note {
  if (typeof id !== 'string' || Number.isNaN(Date.parse(modified)) || typeof pinned !== 'boolean' || !Array.isArray(foldedHeadings)) {
    throw new Error('Invalid saved note')
  }
  return { id, modified, pinned, doc: readNoteDocument(doc), foldedHeadings }
}

const cursorKey = 'cursor'

export async function openLibrary() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('girok', 2)
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) request.result.createObjectStore('notes', { keyPath: 'id' })
      request.result.createObjectStore('sync', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  // Lets a newer version of the app open the library in another tab.
  db.onversionchange = () => db.close()
  const read = <T>(name: string) => new Promise<T[]>((resolve, reject) => {
    const request = db.transaction(name).objectStore(name).getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  // Notes and what sync knows about them change in one transaction, so neither can get ahead of the other.
  function change(edit: (notes: IDBObjectStore, sync: IDBObjectStore) => void) {
    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(['notes', 'sync'], 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      edit(transaction.objectStore('notes'), transaction.objectStore('sync'))
    })
  }
  const notes = new Map<string, Note>()
  for (const record of await read<RecordData>('notes')) notes.set(record.id, { ...record, doc: readNoteDocument(record.doc) })
  const entries = new Map<string, SyncEntry>()
  let cursor = 0
  for (const entry of await read<SyncEntry>('sync')) {
    if (entry.id === cursorKey) cursor = entry.rev
    else entries.set(entry.id, entry)
  }
  return {
    notes,
    remove: (id: string) => change(store => store.delete(id)),
    save: (note: Note) => change(store => store.put(writeNote(note))),
    entries,
    cursor: () => cursor,
    async saveCursor(rev: number) {
      await change((_, sync) => sync.put({ id: cursorKey, rev }))
      cursor = rev
    },
    saveEntry(entry: SyncEntry) {
      entries.set(entry.id, entry)
      return change((_, sync) => sync.put(entry))
    },
    forget(id: string) {
      entries.delete(id)
      return change((_, sync) => sync.delete(id))
    },
    receive(note: Note, entry?: SyncEntry) {
      if (entry) entries.set(entry.id, entry)
      return change((store, sync) => {
        store.put(writeNote(note))
        if (entry) sync.put(entry)
      })
    },
    drop(id: string) {
      entries.delete(id)
      return change((store, sync) => {
        store.delete(id)
        sync.delete(id)
      })
    },
  }
}
