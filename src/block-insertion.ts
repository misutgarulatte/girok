import type { Fragment, ResolvedPos } from 'prosemirror-model'
import { NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { EdgeCaret } from './block-edge.ts'
import { schema } from './schema.ts'

export function dropTarget(view: EditorView, event: DragEvent) {
  const edge = (event.target as Element | null)?.closest?.('.table-edge')
  if (edge) {
    const start = view.posAtDOM(edge.parentElement!.querySelector('tbody')!, 0) - 1
    const left = edge.getAttribute('data-side') === 'left'
    const at = left ? start : start + view.state.doc.nodeAt(start)!.nodeSize
    return new EdgeCaret(view.state.doc.resolve(at), left ? 'left' : 'right')
  }
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
  if (!hit) return null
  const $pos = view.state.doc.resolve(hit.pos)
  if ($pos.parent.inlineContent) return TextSelection.create($pos.doc, $pos.pos)
  if (!$pos.depth) {
    for (const side of ['left', 'right'] as const) {
      const type = (side === 'left' ? $pos.nodeAfter : $pos.nodeBefore)?.type
      if (type === schema.nodes.image || type === schema.nodes.table) return new EdgeCaret($pos, side)
    }
    if ($pos.nodeAfter) return NodeSelection.create($pos.doc, $pos.pos)
  }
  return Selection.near($pos)
}

export function insertBlocks(tr: Transaction, blocks: Fragment, target: ResolvedPos) {
  const { paragraph, heading, image, table } = schema.nodes
  let at = target.depth ? target.after(1) : Math.max(target.pos, tr.doc.firstChild!.nodeSize)
  if (target.depth === 1 && (target.parent.type === paragraph || target.parent.type === heading)) {
    if (!target.parentOffset) {
      at = target.before()
      if (!target.parent.content.size) tr.delete(at, target.after())
    } else if (target.parentOffset < target.parent.content.size) {
      tr.split(target.pos)
      at = target.pos + 1
    }
  }
  tr.insert(at, blocks)
  const end = at + blocks.size
  const $end = tr.doc.resolve(end)
  const last = blocks.lastChild!.type
  if ((!target.depth || !$end.nodeAfter?.isTextblock) && (last === image || last === table)) {
    tr.setSelection(new EdgeCaret($end, 'right'))
  } else {
    if (!$end.nodeAfter?.isTextblock) tr.insert(end, paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, end + 1))
  }
  return tr.scrollIntoView()
}
