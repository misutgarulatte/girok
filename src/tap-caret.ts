import { Plugin } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'

// How far the caret for a document position is from a point on the screen.
function distance(view: EditorView, pos: number, x: number, y: number) {
  const { left, top, bottom } = view.coordsAtPos(pos)
  return Math.hypot(left - x, Math.max(top - y, 0, y - bottom))
}

// iOS snaps a tap to the end of a word. After the last character of a block it can look too far and pick another
// block, or place the caret correctly and then put it back where it was. This returns it to the tapped text.
export const tapCaret = new Plugin({
  view(view) {
    let tap: { x: number; y: number; time: number; pos: number; start: number; end: number } | undefined
    let placed: { pos: number; away: number } | undefined
    const forget = () => { tap = placed = undefined }

    function tapped(event: PointerEvent) {
      forget()
      const target = event.target as Element
      // Formulas, links and buttons place the caret themselves.
      if (event.pointerType !== 'touch' || !event.isPrimary || target.closest('.math, a, button, [contenteditable="false"]')) return
      const { clientX: x, clientY: y } = event
      const pos = view.posAtCoords({ left: x, top: y })?.pos
      if (pos === undefined) return
      const $pos = view.state.doc.resolve(pos)
      if (!$pos.parent.isTextblock || !view.nodeDOM($pos.before())?.contains(target)) return
      tap = { x, y, time: performance.now(), pos, start: $pos.start(), end: $pos.end() }
    }

    function selectionChanged() {
      if (!tap) return
      const selection = document.getSelection()
      const node = selection?.anchorNode
      if (performance.now() - tap.time > 500 || !selection!.isCollapsed || !node || !view.dom.contains(node)) return forget()
      const pos = view.posAtDOM(node, selection!.anchorOffset)
      const away = distance(view, pos, tap.x, tap.y)
      if (pos >= tap.start && pos <= tap.end && (!placed || away <= placed.away)) {
        placed = { pos, away }
        return
      }
      // Having gone past the block, iOS found no more words in it, so the caret belongs at its end.
      const target = view.domAtPos(pos > tap.end ? tap.end : placed?.pos ?? tap.pos)
      forget()
      selection!.collapse(target.node, target.offset)
    }

    view.dom.addEventListener('pointerup', tapped)
    view.dom.addEventListener('beforeinput', forget)
    view.dom.addEventListener('keydown', forget)
    document.addEventListener('selectionchange', selectionChanged)
    return { destroy() {
      view.dom.removeEventListener('pointerup', tapped)
      view.dom.removeEventListener('beforeinput', forget)
      view.dom.removeEventListener('keydown', forget)
      document.removeEventListener('selectionchange', selectionChanged)
    } }
  },
})
