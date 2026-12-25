import type { Node } from 'prosemirror-model'
import { schema } from './schema.ts'

export type NoteJSON = ReturnType<Node['toJSON']>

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

export function readNoteDocument(json: NoteJSON) {
  const doc = schema.nodeFromJSON(json)
  if (doc.type !== schema.topNodeType) throw new Error('Invalid saved document')
  doc.check()
  return doc
}
