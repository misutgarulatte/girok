import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import type { Node } from 'prosemirror-model'
import { commands } from './commands'
import type { CommandName } from './commands'
import { editorPlugins } from './editor'
import { headingFoldsKey } from './heading-folds'
import { mathNodeView } from './math-view'
import { readingFiles } from './media'
import { mountNativeFormat } from './native-format'
import { groupedSaves, imageSender } from './native-saves'
import { notePreview, readNoteDocument } from './note-document'
import type { NoteJSON } from './note-document'
import { schema } from './schema'
import { finishTags, tagKey, tagNames, tagSuggestions } from './tags'
import { tapCaret } from './tap-caret'
import { plainTyping } from './touch-commands'
import 'katex/dist/katex.min.css'
import 'prosemirror-tables/style/tables.css'
import 'prosemirror-view/style/prosemirror.css'
import './style.css'

const note = document.querySelector<HTMLElement>('.note')!
const timestamp = note.querySelector('time')!
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const states = new Map<string, { state: EditorState; modified: string }>()
let editor: EditorView | undefined
let active: string | undefined
let otherTags: string[] = []

function describe(doc: Node) {
  return {
    title: doc.firstChild!.textContent.trim(),
    preview: notePreview(doc),
    tags: tagNames(doc).map(name => ({ key: tagKey(name), name })),
  }
}

function setTimestamp(modified: string) {
  timestamp.dateTime = modified
  timestamp.textContent = timeFormat.format(new Date(modified))
}

let format: ReturnType<typeof mountNativeFormat> | undefined
const touch = matchMedia('(pointer: coarse)').matches
if (touch) {
  document.body.classList.add('touch-editor')
  format = mountNativeFormat(() => editor)
}

const sendImages = imageSender()
const saves = groupedSaves(() => {
  if (!editor || !active) return
  const { state } = editor
  window.webkit.messageHandlers.editor.postMessage({
    id: active, ...sendImages(state.doc), foldedHeadings: [...headingFoldsKey.getState(state)!.folded],
    modified: timestamp.dateTime, ...describe(state.doc),
  })
})

// The formatting bar on touchscreens floats over the end of the note.
const barMargin = { top: 5, right: 5, left: 5,
  get bottom() { return (document.querySelector<HTMLElement>('#format-float')?.offsetHeight || 48) + 24 } }

// Also hands Swift any edit that's still waiting.
function finishEditing() {
  editor?.dispatch(finishTags(editor.state.tr))
  saves.flush()
}

function mount(doc: Node, foldedHeadings: number[], cached?: EditorState) {
  let state = cached
  if (!state) {
    state = EditorState.create({ schema, doc, plugins: [tagSuggestions(() => otherTags), ...editorPlugins()] })
    for (const pos of foldedHeadings) state = state.apply(state.tr.setMeta(headingFoldsKey, pos))
  }
  editor = new EditorView(document.querySelector('#editor')!, {
    state,
    ...(touch ? { scrollMargin: barMargin, scrollThreshold: barMargin, plugins: [plainTyping, tapCaret] } : {}),
    nodeViews: { math_inline: mathNodeView, math_block: mathNodeView },
    // iOS would leave Shift on when a formula or code starts, so there are no automatic capitals anywhere.
    attributes: { autocapitalize: 'none', role: 'textbox', 'aria-label': 'Note', 'aria-multiline': 'true',
      'aria-description': 'Press Escape to move focus out of the editor.', spellcheck: 'true' },
    dispatchTransaction(this: EditorView, tr) {
      const previous = this.state
      const state = previous.apply(tr)
      this.updateState(state)
      format?.update()
      const contentChanged = state.doc !== previous.doc
      if (contentChanged) setTimestamp(new Date().toISOString())
      if (contentChanged || headingFoldsKey.getState(state)!.folded !== headingFoldsKey.getState(previous)!.folded) saves.edited()
    },
  })
  format?.update()
}

const nativeEditor = {
  inspect(docs: NoteJSON[]) {
    return docs.map(doc => describe(readNoteDocument(doc)))
  },
  open(id: string, json: NoteJSON, foldedHeadings: number[], modified: string, tags: string[], focus: boolean) {
    otherTags = tags
    if (id !== active || !editor) {
      const cached = states.get(id)
      const doc = cached?.state.doc ?? readNoteDocument(json)
      if (editor && active) {
        finishEditing()
        // Swift sends its tag list before the outgoing caret's tag is committed.
        otherTags = [...new Set([...tags, ...tagNames(editor.state.doc)])]
        states.set(active, { state: editor.state, modified: timestamp.dateTime })
        editor.destroy()
      }
      active = id
      states.delete(id)
      saves.clear()
      mount(doc, foldedHeadings, cached?.state)
      note.scrollTop = 0
      setTimestamp(cached?.modified ?? modified)
    }
    if (focus) editor!.focus()
  },
  // Swaps in a version from another device, or with no document just checks that nothing would be lost.
  replace(id: string, expected: string, json: NoteJSON | null, foldedHeadings: number[], modified: string) {
    const view = id === active ? editor : undefined
    // A photo on its way in needs this view and its selection.
    if (view && (view.composing || document.querySelector('dialog[open]') || format?.picking || readingFiles())) return false
    if (view && saves.waiting) {
      saves.flush()
      return false
    }
    const held = view ? timestamp.dateTime : states.get(id)?.modified
    // Swift's dates can be off by a millisecond.
    if (held && Math.abs(Date.parse(held) - Date.parse(expected)) > 2) return false
    if (!json) return true
    const doc = readNoteDocument(json)
    const previous = view ? view.state : states.get(id)?.state
    const sameText = previous?.doc.eq(doc) &&
      [...headingFoldsKey.getState(previous)!.folded].join() === foldedHeadings.join()
    if (!view) {
      if (sameText) states.set(id, { state: previous!, modified })
      else states.delete(id)
      return true
    }
    setTimestamp(modified)
    if (sameText) return true
    const { scrollTop } = note
    const focused = view.hasFocus()
    const { head } = view.state.selection
    view.destroy()
    mount(doc, foldedHeadings)
    const { state } = editor!
    editor!.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(Math.min(head, state.doc.content.size)))))
    if (focused) editor!.focus()
    note.scrollTop = scrollTop
    return true
  },
  discard(id: string, tags: string[]) {
    states.delete(id)
    otherTags = tags
    if (active !== id) return
    saves.clear()
    editor?.destroy()
    editor = undefined
    active = undefined
    timestamp.textContent = ''
  },
  finishEditing,
  sendEdits: saves.flush,
  focus() { editor?.focus() },
  finish() { format?.finish() },
  format(action: string) { format?.run(action) },
  insert(template: string) { format?.insert(template) },
  covered(height: number) { format?.covered(height) },
  execute(command: CommandName) {
    if (document.querySelector('dialog[open]') && (command === 'undo' || command === 'redo')) {
      return document.execCommand(command)
    }
    if (!editor) return false
    const handled = commands[command](editor.state, editor.dispatch, editor)
    if (handled) editor.focus()
    return handled
  },
}

declare global {
  interface Window {
    webkit: { messageHandlers: { editor: { postMessage(message: unknown): void } } }
    girokEditor: typeof nativeEditor
  }
}

window.girokEditor = nativeEditor
// Timers slow down or stop in the background.
window.addEventListener('blur', saves.flush)
document.addEventListener('visibilitychange', saves.flush)
let zoomPercent = 100
document.addEventListener('keydown', event => {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.defaultPrevented ||
      event.isComposing || !['+', '=', '-', '0'].includes(event.key) || document.querySelector('dialog[open]')) return
  event.preventDefault()
  if (event.key === '0') zoomPercent = 100
  else zoomPercent = Math.max(50, Math.min(200, zoomPercent + (event.key === '-' ? -10 : 10)))
  document.querySelector<HTMLElement>('.note-content')!.style.setProperty('zoom', String(zoomPercent / 100))
})
