import type { Node } from 'prosemirror-model'
import type { NoteJSON } from './note-document.ts'

const delay = 1000

// Sends the first edit at once and later ones at most once a second, so typing doesn't write the note on every key.
export function groupedSaves(send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting = false
  function post() {
    waiting = false
    timer = setTimeout(() => {
      timer = undefined
      if (waiting) post()
    }, delay)
    send()
  }
  function clear() {
    clearTimeout(timer)
    timer = undefined
    waiting = false
  }
  return {
    get waiting() { return waiting },
    edited() {
      if (timer === undefined) post()
      else waiting = true
    },
    flush() {
      const unsent = waiting
      clear()
      if (unsent) send()
    },
    clear,
  }
}

// Swift keeps every image it's given, so each one crosses over once and later edits only name it.
export function imageSender() {
  const names = new Map<string, string>()
  return (doc: Node): { doc: NoteJSON; images?: Record<string, string> } => {
    const images: Record<string, string> = {}
    let found = false
    const replace = (node: NoteJSON) => {
      const src = node.type === 'image' && node.attrs.src
      if (src && src.startsWith('data:')) {
        found = true
        let name = names.get(src)
        if (!name) {
          name = 'girok-image:' + names.size
          names.set(src, name)
          images[name] = src
        }
        // The attributes belong to the live document.
        node.attrs = { ...node.attrs, src: name }
      }
      node.content?.forEach(replace)
    }
    const json = doc.toJSON()
    replace(json)
    return found ? { doc: json, images } : { doc: json }
  }
}
