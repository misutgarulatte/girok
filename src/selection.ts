import type { Node } from 'prosemirror-model'
import { AllSelection, NodeSelection, Selection, TextSelection } from 'prosemirror-state'
import type { Command, SelectionBookmark } from 'prosemirror-state'
import { CellSelection, TableMap } from 'prosemirror-tables'

// Structural boundaries include every body block, even a trailing table or atom,
// without including the required title node in copy/delete/replace operations.
export class NoteBodySelection extends Selection {
  constructor(doc: Node) {
    super(doc.resolve(doc.firstChild!.nodeSize), doc.resolve(doc.content.size))
  }

  eq(other: Selection) {
    return other instanceof NoteBodySelection && other.from === this.from && other.to === this.to
  }

  map(doc: Node): Selection {
    return bodyBookmark.resolve(doc)
  }

  toJSON() { return { type: 'girokNoteBody' } }

  getBookmark(): SelectionBookmark { return bodyBookmark }
}

const bodyBookmark: SelectionBookmark = {
  map() { return this },
  resolve(doc) { return doc.childCount > 1 ? new NoteBodySelection(doc) : Selection.atEnd(doc) },
}

function extent(selection: Selection) {
  return {
    from: Math.min(...selection.ranges.map(range => range.$from.pos)),
    to: Math.max(...selection.ranges.map(range => range.$to.pos)),
  }
}

function sameScope(a: Selection, b: Selection) {
  return a.constructor === b.constructor && a.ranges.length === b.ranges.length &&
    a.ranges.every(range => b.ranges.some(other =>
      range.$from.pos === other.$from.pos && range.$to.pos === other.$to.pos))
}

export const selectProgressively: Command = (state, dispatch) => {
  const { doc, selection } = state
  if (selection instanceof AllSelection) return true
  const candidates: Selection[] = []
  const current = extent(selection)
  if (!(selection instanceof NoteBodySelection)) {
    const { $from } = selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth)
      if (node.inlineContent && !(selection instanceof CellSelection)) {
        candidates.push(TextSelection.create(doc, $from.start(depth), $from.end(depth)))
      }
      switch (node.type.name) {
        case 'list_item':
        case 'bullet_list':
        case 'ordered_list':
          candidates.push(NodeSelection.create(doc, $from.before(depth)))
          break
        case 'table_cell':
        case 'table_header':
          if (!(selection instanceof CellSelection)) candidates.push(CellSelection.create(doc, $from.before(depth)))
          break
        case 'table': {
          const map = TableMap.get(node)
          const start = $from.start(depth)
          candidates.push(CellSelection.create(doc, start + map.map[0], start + map.map[map.map.length - 1]))
          break
        }
      }
    }
    if (doc.childCount > 1) candidates.push(new NoteBodySelection(doc))
  }
  candidates.push(new AllSelection(doc))
  const next = candidates.find(candidate => {
    const bounds = extent(candidate)
    return (!candidate.empty || candidate instanceof CellSelection) && !sameScope(candidate, selection) && bounds.from <= current.from && bounds.to >= current.to
  })!
  if (dispatch) dispatch(state.tr.setSelection(next).scrollIntoView())
  return true
}
