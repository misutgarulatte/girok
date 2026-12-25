import { NodeSelection } from 'prosemirror-state'
import type { Command, EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { commands } from './commands'
import { activeFormats, blockStyle, formatContext } from './format-state'
import { renderMath } from './math'
import { insertPhotos, replacePhoto } from './media'
import { insertTemplate, touchCommands } from './touch-commands'

const tools = { ...commands, ...touchCommands }
type Tool = keyof typeof tools

// The buttons that are only offered when they'd do something.
const checked: Tool[] = [
  'undo', 'redo', 'toggleInlineMath', 'toggleInlineCode', 'toggleBold', 'toggleItalic', 'toggleHighlight', 'editLink', 'openLink',
  'indentList', 'outdentList', 'insertTable', 'insertTableRow', 'insertTableColumn', 'deleteTableRow', 'deleteTableColumn', 'insertImage',
  'fraction', 'power', 'subscript', 'root', 'sum', 'parentheses', 'braces', 'brackets', 'quotes', 'equals', 'semicolon', 'codeTab',
  'turnIntoBody', 'turnIntoHeading', 'turnIntoSubheading', 'turnIntoMath', 'turnIntoCode', 'turnIntoBullets', 'turnIntoNumbers',
  'toggleBlockAlignment',
]

const selectedImage = ({ selection }: EditorState) =>
  selection instanceof NodeSelection && selection.node.type.name === 'image' ? selection.node : null

const resizeImage = (previewSize: 'small' | 'large'): Command => (state, dispatch) => {
  if (!selectedImage(state)) return false
  const { from } = state.selection
  const tr = state.tr.setNodeAttribute(from, 'previewSize', previewSize)
  dispatch?.(tr.setSelection(NodeSelection.create(tr.doc, from)))
  return true
}

const imageCommands: Record<string, Command> = {
  imageSmall: resizeImage('small'),
  imageLarge: resizeImage('large'),
  deleteImage(state, dispatch) {
    if (!selectedImage(state)) return false
    dispatch?.(state.tr.deleteSelection().scrollIntoView())
    return true
  },
}

// Autocorrect would rewrite code and formulas.
function correctTyping(view: EditorView, relay: HTMLElement) {
  const context = formatContext(view.state)
  const on = context === 'text' || context === 'table'
  const { dom } = view
  if (view.composing || dom.getAttribute('autocorrect') === (on ? 'on' : 'off')) return
  dom.setAttribute('autocorrect', on ? 'on' : 'off')
  if (!view.hasFocus()) return
  // iOS reads this setting only when focus arrives from another field.
  relay.focus({ preventScroll: true })
  view.focus()
}

// The note shows a formula's source while it is being edited, so its result goes above the bar.
function formulaPreview(root: HTMLElement, editor: () => EditorView | undefined) {
  const float = root.querySelector<HTMLElement>('#format-float')!
  const preview = root.querySelector<HTMLElement>('#format-preview')!
  let source: string | null = null
  return (state: EditorState) => {
    const formula = formatContext(state) === 'formula' ? state.selection.$from.parent : null
    const next = formula && formula.textContent
    if (next === source) return
    const height = float.offsetHeight
    source = next
    if (!next?.trim()) {
      preview.hidden = true
      return
    }
    try {
      preview.innerHTML = renderMath(next, !formula!.isInline)
      // A template such as ()/() has nothing to show until it is filled in.
      preview.hidden = !preview.querySelector('.katex-html')?.textContent?.replace(/[\s\u200b]/g, '')
    } catch {
      // Keep the last good result until the formula can be read again.
    }
    // The strip can grow over the line being typed.
    const view = editor()
    if (view && float.offsetHeight > height) view.dispatch(view.state.tr.scrollIntoView())
  }
}

// The iPhone app draws the formatting bar. This tells it what applies at the cursor and carries out its buttons.
export function mountNativeFormat(editor: () => EditorView | undefined) {
  const post = (message: object) => window.webkit?.messageHandlers?.editor?.postMessage(message)
  const root = document.createElement('div')
  root.id = 'format-tools'
  root.innerHTML = `
    <div id="format-float"><div id="format-preview" aria-hidden="true" hidden></div></div>
    <input type="file" accept="image/*" multiple hidden>
    <textarea class="format-relay" tabindex="-1" aria-hidden="true"></textarea>`
  document.body.append(root)
  const picker = root.querySelector('input')!
  const relay = root.querySelector('textarea')!
  const showPreview = formulaPreview(root, editor)
  let sent = ''
  let sentFocus = ''
  let frame = 0

  picker.onchange = () => {
    const view = editor()
    const files = Array.from(picker.files ?? [])
    if (view && !picker.multiple) files.slice(0, 1).forEach(file => replacePhoto(view, file))
    else if (view) insertPhotos(view, files)
    // Otherwise picking the same photo again would go unnoticed.
    picker.value = ''
  }

  function update() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const view = editor()
      if (!view) return
      const { state } = view
      const image = selectedImage(state)
      const style = image ? 'image' : blockStyle(state) ?? 'mixed'
      const context = formatContext(state)
      const format = {
        context: context !== 'text' ? context : style === 'bullets' || style === 'numbers' ? 'list'
          : style === 'title' || style === 'image' ? style : context,
        style,
        active: [...activeFormats(state), ...(image ? [image.attrs.previewSize === 'small' ? 'imageSmall' : 'imageLarge'] : [])],
        available: checked.filter(action => tools[action](state, undefined, view)),
      }
      const json = JSON.stringify(format)
      if (json !== sent) {
        sent = json
        post({ format })
      }
      postFocus()
      showPreview(state)
      correctTyping(view, relay)
    })
  }

  function run(command: Command) {
    const view = editor()
    if (view && command(view.state, view.dispatch, view) && !document.querySelector('dialog[open]')) view.focus()
  }

  // The bar is only for the note, not for the fields of a dialog.
  function postFocus() {
    const focus = document.querySelector('dialog[open]') ? 'dialog'
      : editor()?.hasFocus() || document.activeElement === relay ? 'note' : 'none'
    if (focus !== sentFocus) post({ focus })
    sentFocus = focus
  }
  document.addEventListener('focusin', postFocus)
  // Focus may be on its way straight back to the note.
  document.addEventListener('focusout', () => { setTimeout(postFocus) })
  // WebKit doesn't always notice the bar, so the app reports how much of the page is covered.
  const viewport = window.visualViewport
  viewport?.addEventListener('scroll', () => document.body.style.setProperty('--visible-top', viewport.offsetTop + 'px'))
  update()
  return {
    update,
    run(action: string) {
      if (action === 'photo' || action === 'replacePhoto') {
        picker.multiple = action === 'photo'
        picker.click()
      } else if (action in imageCommands) run(imageCommands[action])
      else if (action in tools) run(tools[action as Tool])
    },
    covered(height: number) { document.body.style.setProperty('--visible-height', `calc(100vh - ${height}px)`) },
    finish() {
      const view = editor()
      const parent = view?.state.selection.$from.parent
      if (view && parent?.type.name === 'math_inline' && !parent.content.size) touchCommands.done(view.state, view.dispatch, view)
      const focused = document.activeElement as HTMLElement | null
      focused?.blur()
    },
    insert(template: string) { run(insertTemplate(template)) },
  }
}
