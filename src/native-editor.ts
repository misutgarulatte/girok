import { TextSelection } from 'prosemirror-state'
import type { EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { Node } from 'prosemirror-model'
import { commands } from './commands'
import type { CommandName } from './commands'
import { headingFoldsKey } from './heading-folds'
import { mountNativeFormat } from './native-format'
import { groupedSaves, imageSender } from './native-saves'
import { notePreview, readNoteDocument } from './note-document'
import type { NoteJSON } from './note-document'
import { handleNoteZoom, mountNoteEditor } from './note-editor'
import { finishTags, tagKey, tagNames, tagsIn } from './tags'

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
    tags: tagNames(tagsIn(doc)).map(name => ({ key: tagKey(name), name })),
  }
}

function setTimestamp(modified: string) {
  timestamp.dateTime = modified
  timestamp.textContent = timeFormat.format(new Date(modified))
}

let format: ReturnType<typeof mountNativeFormat> | undefined
if (matchMedia('(pointer: coarse)').matches) {
  document.body.classList.add('touch-editor')
  format = mountNativeFormat(() => editor)
}

const sendImages = imageSender()
const saves = groupedSaves(() => {
  if (!editor || !active) return
  const { state } = editor
  window.webkit?.messageHandlers?.editor?.postMessage({
    id: active, ...sendImages(state.doc), foldedHeadings: [...headingFoldsKey.getState(state)!.folded],
    modified: timestamp.dateTime, ...describe(state.doc),
  })
})

// Also hands Swift any edit that's still waiting.
function finishEditing() {
  editor?.dispatch(finishTags(editor.state.tr))
  saves.flush()
}

function mount(doc: Node, foldedHeadings: number[], cached?: EditorState) {
  editor = mountNoteEditor(doc, foldedHeadings, cached, () => otherTags, (_doc, _folds, contentChanged) => {
    if (contentChanged) setTimestamp(new Date().toISOString())
    saves.edited()
  }, () => format?.update())
  format?.update()
}

const nativeEditor = {
  inspect(records: { id: string; doc: NoteJSON }[]) {
    return records.map(({ id, doc }) => ({ id, ...describe(readNoteDocument(doc)) }))
  },
  open(id: string, json: NoteJSON, foldedHeadings: number[], modified: string, tags: string[], focus: boolean) {
    otherTags = tags
    if (id !== active || !editor) {
      const cached = states.get(id)
      const doc = cached?.state.doc ?? readNoteDocument(json)
      if (editor && active) {
        finishEditing()
        // Swift sends its tag list before the outgoing caret's tag is committed.
        otherTags = [...new Set([...tags, ...tagNames(tagsIn(editor.state.doc))])]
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
    if (view && (view.composing || document.querySelector('dialog[open]'))) return false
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
  snapshot(id: string) {
    if (id !== active || !editor) return null
    finishEditing()
    const doc = editor.state.doc
    return { doc: doc.toJSON(), foldedHeadings: [...headingFoldsKey.getState(editor.state)!.folded], summary: { id, ...describe(doc) } }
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
    webkit?: { messageHandlers?: { editor?: { postMessage(message: unknown): void } } }
    girokEditor: typeof nativeEditor
  }
}

window.girokEditor = nativeEditor
// Timers slow down or stop in the background.
window.addEventListener('blur', saves.flush)
document.addEventListener('visibilitychange', saves.flush)
document.addEventListener('keydown', event => {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.defaultPrevented ||
      event.isComposing || document.querySelector('dialog[open]')) return
  handleNoteZoom(event)
})
