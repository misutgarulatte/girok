import { EditorState } from 'prosemirror-state'
import type { Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import type { Node } from 'prosemirror-model'
import { schema } from './schema'
import { editorPlugins } from './editor'
import { headingFoldsKey } from './heading-folds'
import { mathNodeView } from './math-view'
import { tagSuggestions } from './tags'
import { tapCaret } from './tap-caret'
import { plainTyping } from './touch-commands'
import 'katex/dist/katex.min.css'
import 'prosemirror-tables/style/tables.css'
import 'prosemirror-view/style/prosemirror.css'
import './style.css'

const touch = matchMedia('(pointer: coarse)').matches
// The formatting bar on touchscreens floats over the end of the note.
const barMargin = { top: 5, right: 5, left: 5,
  get bottom() { return (document.querySelector<HTMLElement>('#format-float')?.offsetHeight || 48) + 24 } }

export function mountNoteEditor(
  doc: Node, foldedHeadings: number[], cached: EditorState | undefined, otherTags: () => Iterable<string>,
  changed: (doc: Node, foldedHeadings: number[], contentChanged: boolean) => void,
  updated?: () => void,
) {
  let state = cached
  if (!state) {
    state = EditorState.create({ schema, doc, plugins: [tagSuggestions(otherTags), ...editorPlugins()] })
    for (const pos of foldedHeadings) state = state.apply(state.tr.setMeta(headingFoldsKey, pos))
  }
  return new EditorView(document.querySelector('#editor')!, {
    state,
    ...(touch ? { scrollMargin: barMargin, scrollThreshold: barMargin, plugins: [plainTyping, tapCaret] } : {}),
    nodeViews: { math_inline: mathNodeView, math_block: mathNodeView },
    // iOS would leave Shift on when a formula or code starts, so there are no automatic capitals anywhere.
    attributes: { autocapitalize: 'none', role: 'textbox', 'aria-label': 'Note', 'aria-multiline': 'true',
      'aria-description': 'Press Escape to move focus out of the editor.', spellcheck: 'true' },
    dispatchTransaction(this: EditorView, tr: Transaction) {
      const previous = this.state
      const state = this.state.apply(tr)
      this.updateState(state)
      updated?.()
      const contentChanged = state.doc !== previous.doc
      const folded = headingFoldsKey.getState(state)!.folded
      if (contentChanged || folded !== headingFoldsKey.getState(previous)!.folded) {
        changed(state.doc, [...folded], contentChanged)
      }
    },
  })
}

let zoomPercent = 100
export function handleNoteZoom(event: KeyboardEvent) {
  if (!['+', '=', '-', '0'].includes(event.key)) return false
  event.preventDefault()
  if (event.key === '0') zoomPercent = 100
  else zoomPercent = Math.max(50, Math.min(200, zoomPercent + (event.key === '-' ? -10 : 10)))
  document.querySelector<HTMLElement>('.note-content')!.style.setProperty('zoom', String(zoomPercent / 100))
  return true
}
