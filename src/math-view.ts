import { renderMath } from './math.ts'
import { NodeSelection, Plugin, Selection, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { NodeView, EditorView } from 'prosemirror-view'
import type { Node } from 'prosemirror-model'

function isMath(node: Node) {
  return node.type.name === 'math_inline' || node.type.name === 'math_block'
}

function moveAcrossMath(view: EditorView, key: string) {
  const vertical = key === 'ArrowUp' || key === 'ArrowDown'
  const forward = key === 'ArrowRight' || key === 'ArrowDown'
  const dir = forward ? 1 : -1
  const { selection, doc } = view.state
  if (selection instanceof NodeSelection && isMath(selection.node)) {
    if (vertical && selection.node.isInline) return null
    const end = vertical ? !forward : forward
    return TextSelection.create(doc, end ? selection.to - 1 : selection.from + 1)
  }

  const cursor = selection instanceof TextSelection && selection.$cursor
  if (!cursor) return null
  const atTextEdge = cursor.parentOffset === (forward ? cursor.parent.content.size : 0)
  if (!vertical) {
    if (atTextEdge && cursor.parent.isInline && isMath(cursor.parent)) {
      return TextSelection.create(doc, forward ? cursor.after() : cursor.before())
    }
    const inline = forward ? cursor.nodeAfter : cursor.nodeBefore
    if (inline?.isInline && isMath(inline)) return TextSelection.create(doc, cursor.pos + dir)
    if (!atTextEdge) return null
  }

  const boundary = doc.resolve(forward ? cursor.after(1) : cursor.before(1))
  const neighbor = forward ? boundary.nodeAfter : boundary.nodeBefore
  if (!neighbor) return null
  const leavingMath = cursor.parent.type.name === 'math_block'
  if (!leavingMath && neighbor.type.name !== 'math_block') return null
  // Leave image and table edges to the block edge plugin.
  if (neighbor.isLeaf || neighbor.type.spec.tableRole === 'table') return null
  const start = forward ? boundary.pos : boundary.pos - neighbor.nodeSize
  if ((view.nodeDOM(start) as Element | null)?.classList?.contains('folded-content')) return null

  for (let depth = cursor.depth - 1; depth > 0; depth--) {
    // Up and Down can leave a table from any cell in its first or last row.
    if (vertical && cursor.node(depth).type.spec.tableRole === 'row') continue
    const edge = forward ? cursor.indexAfter(depth) === cursor.node(depth).childCount : cursor.index(depth) === 0
    if (!edge) return null
  }
  if (vertical && !view.endOfTextblock(forward ? 'down' : 'up')) return null
  return Selection.findFrom(boundary, dir, true)
}

export const mathEditing = new Plugin({
  props: {
    handleKeyDown(view, event) {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) ||
          event.altKey || event.metaKey || event.ctrlKey || event.isComposing || view.composing) return false
      if (event.shiftKey) {
        const { doc, selection } = view.state
        if (event.key !== 'ArrowRight' || !(selection instanceof TextSelection)) return false
        const formula = selection.$head.nodeAfter
        if (formula?.type !== doc.type.schema.nodes.math_inline) return false

        const next = TextSelection.create(doc, selection.anchor, selection.head + formula.nodeSize)
        view.dispatch(view.state.tr.setSelection(next).scrollIntoView())
        return true
      }
      const next = moveAcrossMath(view, event.key)
      if (!next) return false
      view.dispatch(view.state.tr.setSelection(next).scrollIntoView())
      return true
    },
    handleDOMEvents: {
      beforeinput(view, event) {
        const { $from, $to } = view.state.selection
        // Empty inline math has no DOM text node for the browser to edit.
        // Apply plain input directly, while leaving IME composition to ProseMirror.
        if (!$from.parent.isInline || !isMath($from.parent) || $from.parent.content.size ||
            !$from.sameParent($to) || event.isComposing ||
            event.inputType !== 'insertText' || event.data === null) return false
        event.preventDefault()
        const { from, to } = view.state.selection
        const insert = () => view.state.tr.insertText(event.data!).scrollIntoView()
        if (!view.someProp('handleTextInput', handle => handle(view, from, to, event.data!, insert))) view.dispatch(insert())
        return true
      },
    },
    decorations(state) {
      const { $from, $to } = state.selection
      if (!isMath($from.parent) || !$from.sameParent($to)) return DecorationSet.empty
      const decorations = [Decoration.node($from.before(), $from.after(), { 'data-editing': 'true' }, { editingMath: true })]
      if ($from.parent.isInline && !$from.parent.content.size) {
        // ProseMirror supplies a caret-bearing break for empty textblocks only.
        decorations.push(Decoration.widget($from.start(), () => document.createElement('br'), {
          key: 'empty-inline-math-break', raw: true,
        }))
      }
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

export function mathNodeView(node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]): NodeView {
  const block = node.type.name === 'math_block'
  const dom = document.createElement(block ? 'div' : 'span')
  function setEditable(outer: readonly Decoration[]) {
    dom.contentEditable = outer.some(decoration => decoration.spec.editingMath) ? 'inherit' : 'false'
  }
  setEditable(decorations)
  dom.className = block ? 'math math-block' : 'math math-inline'
  dom.dataset.math = block ? 'block' : 'inline'
  const preview = document.createElement('span')
  preview.className = 'math-preview'
  preview.contentEditable = 'false'
  const contentDOM = document.createElement('span')
  contentDOM.className = 'math-source'
  contentDOM.spellcheck = false
  if (block) contentDOM.dataset.placeholder = 'AsciiMath · e.g. sqrt(x)/2'
  dom.append(preview, contentDOM)

  function render(value: Node) {
    try {
      preview.innerHTML = renderMath(value.textContent, block)
    } catch {
      // Incomplete or unsupported input must remain editable as plain source.
      preview.textContent = value.textContent
    }
    preview.setAttribute('aria-label', value.textContent || 'Empty formula; click to edit')
  }
  render(node)
  preview.addEventListener('mousedown', event => {
    const pos = getPos()
    if (pos === undefined || event.button !== 0) return
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)))
    view.focus()
    // Hit-test the visible source after replacing the typeset preview.
    const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
    if (hit) {
      const target = Math.max(pos + 1, Math.min(pos + node.nodeSize - 1, hit.pos))
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)))
    }
  })

  return {
    dom,
    contentDOM,
    setSelection(anchor, head) {
      // WebKit can treat the end of the source and the start of the following
      // text as equivalent. Put the DOM selection on the editable side.
      const pos = getPos()
      if (pos === undefined) return
      const endpoint = (offset: number) => node.content.size
        ? view.domAtPos(pos + 1 + offset, offset ? -1 : 1)
        : { node: contentDOM, offset: 0 }
      const a = endpoint(anchor), h = endpoint(head)
      document.getSelection()?.setBaseAndExtent(a.node, a.offset, h.node, h.offset)
    },
    update(next, outer) {
      if (next.type !== node.type) return false
      setEditable(outer)
      if (next.textContent !== node.textContent) render(next)
      node = next
      return true
    },
    ignoreMutation(mutation) {
      if (mutation.type === 'selection') return false
      return preview.contains(mutation.target) || mutation.target === dom && mutation.type === 'attributes'
    },
  }
}
