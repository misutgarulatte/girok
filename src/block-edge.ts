import type { Node, ResolvedPos } from 'prosemirror-model'
import { NodeSelection, Plugin, Selection, TextSelection } from 'prosemirror-state'
import type { Command, EditorState, SelectionBookmark } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorView } from 'prosemirror-view'
import { isolateHistory } from './table-commands.ts'
import { schema } from './schema.ts'

type Side = 'left' | 'right'

export function objectAt(pos: ResolvedPos, side: Side) {
  const node = side === 'left' ? pos.nodeAfter : pos.nodeBefore
  return node?.type === schema.nodes.table || node?.type === schema.nodes.image ? node : null
}

// Adjacent objects share a document position but have two distinct visual edges.
export class EdgeCaret extends Selection {
  readonly side: Side
  constructor(pos: ResolvedPos, side: Side) {
    super(pos, pos)
    this.side = side
  }
  visible = false

  get object() { return objectAt(this.$head, this.side)! }
  get objectStart() { return this.side === 'left' ? this.head : this.head - this.object.nodeSize }
  eq(other: Selection) { return other instanceof EdgeCaret && this.head === other.head && this.side === other.side }
  map(doc: Node, mapping: Parameters<Selection['map']>[1]) {
    return this.getBookmark().map(mapping).resolve(doc)
  }
  toJSON() { return { type: 'girokEdgeCaret', pos: this.head, side: this.side } }
  getBookmark() { return edgeBookmark(this.head, this.side) }
}

function edgeBookmark(pos: number, side: Side): SelectionBookmark {
  return {
    map: mapping => edgeBookmark(mapping.map(pos, side === 'left' ? 1 : -1), side),
    resolve(doc) {
      const at = doc.resolve(pos)
      return objectAt(at, side) ? new EdgeCaret(at, side) : Selection.near(at)
    },
  }
}

function textAtEdge(state: EditorState, caret: EdgeCaret) {
  const tr = state.tr
  const before = caret.side === 'left'
  const neighbor = before ? caret.$head.nodeBefore : caret.$head.nodeAfter
  let pos = caret.head + 1
  if (neighbor?.type === schema.nodes.paragraph) {
    if (before) pos = caret.head - 1
  } else {
    tr.insert(caret.head, schema.nodes.paragraph.create())
  }
  return tr.setSelection(TextSelection.create(tr.doc, pos))
}

export const insertTabAtEdge: Command = (state, dispatch) => {
  const sel = state.selection
  if (!(sel instanceof EdgeCaret)) return false
  if (dispatch) dispatch(textAtEdge(state, sel).insertText('\t').scrollIntoView())
  return true
}

function adjacentEdge(boundary: ResolvedPos, forward: boolean): EdgeCaret | null {
  // An arrow can leave a list only past its first or last item.
  if (boundary.depth) {
    if (forward ? boundary.nodeAfter : boundary.nodeBefore) return null
    boundary = boundary.doc.resolve(forward ? boundary.after() : boundary.before())
  }
  const side = forward ? 'left' : 'right'
  return objectAt(boundary, side) ? new EdgeCaret(boundary, side) : null
}

function moveFromEdge(caret: EdgeCaret, right: boolean) {
  const dir = right ? 1 : -1
  if (right === (caret.side === 'left')) {
    if (caret.object.type === schema.nodes.table) {
      return Selection.near(caret.$head.doc.resolve(caret.head + dir), dir)
    }
    const other = caret.$head.doc.resolve(caret.head + dir * caret.object.nodeSize)
    return new EdgeCaret(other, right ? 'right' : 'left')
  }
  return adjacentEdge(caret.$head, right) ?? Selection.findFrom(caret.$head, dir, true)
}

function deleteAtEdge(view: EditorView, sel: EdgeCaret, forward: boolean) {
  const target = forward === (sel.side === 'left') ? sel : adjacentEdge(sel.$head, forward)
  if (target) {
    const from = target.objectStart
    view.dispatch(isolateHistory(view.state.tr.delete(from, from + target.object.nodeSize)).scrollIntoView())
    return true
  }
  const next = Selection.findFrom(sel.$head, forward ? 1 : -1, true)
  if (!next) return true
  view.dispatch(view.state.tr.setSelection(next))
  // Native deletion handles graphemes. Stop at an empty block to avoid a structural join.
  return next.$head.parent.content.size === 0
}

export const blockEdge = new Plugin({
  props: {
    decorations(state) {
      const sel = state.selection
      if (!(sel instanceof EdgeCaret)) return null
      const from = sel.objectStart
      return DecorationSet.create(state.doc, [Decoration.node(from, from + sel.object.nodeSize,
        { 'data-caret-side': sel.side })])
    },
    handleTextInput(view, _from, _to, text) {
      const sel = view.state.selection
      if (!(sel instanceof EdgeCaret)) return false
      view.dispatch(textAtEdge(view.state, sel).insertText(text).scrollIntoView())
      return true
    },
    handleDOMEvents: {
      beforeinput(view, event) {
        const sel = view.state.selection
        if (!(sel instanceof EdgeCaret)) return false
        if (event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward') {
          if (!deleteAtEdge(view, sel, event.inputType === 'deleteContentForward')) return false
          event.preventDefault()
          return true
        }
        if (event.inputType.startsWith('insert') && !['insertFromPaste', 'insertFromDrop'].includes(event.inputType)) view.dispatch(textAtEdge(view.state, sel))
        return false
      },
    },
    nodeViews: {
      table(_node, view, getPos) {
        const dom = document.createElement('div')
        dom.className = 'note-table'
        const table = document.createElement('table')
        const contentDOM = table.createTBody()
        dom.append(table)
        for (const side of ['left', 'right'] as const) {
          const edge = document.createElement('button')
          edge.type = 'button'
          edge.className = 'table-edge'
          edge.dataset.side = side
          edge.contentEditable = 'false'
          edge.title = 'Place caret ' + (side === 'left' ? 'before' : 'after') + ' table'
          edge.setAttribute('aria-label', edge.title)
          edge.onmousedown = event => event.preventDefault()
          edge.onclick = () => {
            const pos = getPos()
            if (pos === undefined) return
            const { state } = view
            const at = side === 'left' ? pos : pos + state.doc.nodeAt(pos)!.nodeSize
            view.dispatch(state.tr.setSelection(new EdgeCaret(state.doc.resolve(at), side)))
            view.focus()
          }
          dom.append(edge)
        }
        return { dom, contentDOM, stopEvent: event => !(event.type.startsWith('drag') || event.type === 'drop') &&
          (event.target as HTMLElement).classList?.contains('table-edge') }
      },
    },
    handleKeyDown(view, event) {
      if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing || view.composing) return false
      const { state } = view
      const sel = state.selection
      const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown'
      const right = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      const arrow = vertical || right || event.key === 'ArrowLeft'
      if (arrow && sel instanceof NodeSelection && objectAt(sel.$from, 'left')) {
        const next = new EdgeCaret(right ? sel.$to : sel.$from, right ? 'right' : 'left')
        view.dispatch(state.tr.setSelection(next).scrollIntoView())
        return true
      }
      if (sel instanceof EdgeCaret) {
        if (arrow) {
          const next = moveFromEdge(sel, right)
          if (next) view.dispatch(state.tr.setSelection(next).scrollIntoView())
        } else if (event.key === 'Backspace' || event.key === 'Delete') {
          return deleteAtEdge(view, sel, event.key === 'Delete')
        } else if (event.key === 'Enter') {
          const tr = sel.side === 'left'
            ? state.tr.insert(sel.head, schema.nodes.paragraph.create()) : textAtEdge(state, sel)
          if (sel.side === 'left') tr.setSelection(TextSelection.create(tr.doc, sel.head + 1))
          view.dispatch(tr.scrollIntoView())
        } else return false
        return true
      }
      if (!arrow || !(sel instanceof TextSelection) || !sel.$cursor) return false
      const pos = sel.$cursor
      if (vertical ? !view.endOfTextblock(right ? 'down' : 'up')
        : pos.parentOffset !== (right ? pos.parent.content.size : 0)) return false
      const role = pos.parent.type.spec.tableRole
      let next: EdgeCaret
      if (role === 'cell' || role === 'header_cell') {
        for (const depth of vertical ? [-2] : [-1, -2]) {
          if (right ? pos.indexAfter(depth) !== pos.node(depth).childCount : pos.index(depth) !== 0) return false
        }
        next = new EdgeCaret(state.doc.resolve(right ? pos.after(-2) : pos.before(-2)), right ? 'right' : 'left')
      } else {
        if (!pos.parent.isTextblock) return false
        const boundary = state.doc.resolve(right ? pos.after() : pos.before())
        const edge = adjacentEdge(boundary, right)
        if (!edge) return false
        next = edge
      }
      view.dispatch(state.tr.setSelection(next).scrollIntoView())
      return true
    },
  },
})
