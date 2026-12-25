import type { EditorView } from 'prosemirror-view'
import type { Node as NoteNode } from 'prosemirror-model'
import type { Command, NodeSelection } from 'prosemirror-state'
import { commands } from './commands'
import { icon } from './format-icons'
import type { IconName } from './format-icons'
import { activeFormats, blockStyle, formatContext } from './format-state'
import type { BlockStyle } from './format-state'
import { renderMath } from './math'
import { insertPhotos } from './media'
import { insertTemplate, touchCommands } from './touch-commands'

const tools = { ...commands, ...touchCommands }
type Tool = keyof typeof tools
type Action = Tool | 'panel' | 'closePanel' | 'photo' | 'symbols'
type Control = [Action, IconName, string]

const inline: Control[] = [
  ['toggleInlineMath', 'root', 'Inline formula'], ['toggleInlineCode', 'code', 'Inline code'],
  ['toggleBold', 'bold', 'Bold'], ['toggleItalic', 'italic', 'Italic'], ['toggleHighlight', 'highlight', 'Highlight'],
  ['editLink', 'link', 'Insert or edit a link'], ['openLink', 'open', 'Open link'],
]
const addRow: Control = ['insertTableRow', 'addRow', 'Add row']
const addColumn: Control = ['insertTableColumn', 'addColumn', 'Add column']
const history: Control[] = [['undo', 'undo', 'Undo'], ['redo', 'redo', 'Redo']]

// One row for each place the cursor can be.
const rows = {
  text: [...inline, ['indentList', 'indent', 'Indent list item'], ['outdentList', 'outdent', 'Outdent list item'], ...history],
  table: [...inline, addRow, addColumn, ...history],
  formula: [
    ['fraction', 'fraction', 'Fraction'], ['power', 'power', 'Power'], ['subscript', 'subscript', 'Subscript'],
    ['root', 'root', 'Square root'], ['parentheses', 'parentheses', 'Parentheses'], ['symbols', 'symbols', 'Greek letters and symbols'],
    ['sum', 'math', 'Sum'], ...history,
  ],
  code: [
    ['codeTab', 'tab', 'Tab'], ['braces', 'braces', 'Braces'], ['parentheses', 'parentheses', 'Parentheses'],
    ['brackets', 'brackets', 'Square brackets'], ['equals', 'equals', 'Equals'], ['quotes', 'quotes', 'Quotes'],
    ['semicolon', 'semicolon', 'Semicolon'], ...history,
  ],
} satisfies Record<string, Control[]>

const blocks: [Action, IconName, string, BlockStyle?][] = [
  ['turnIntoBody', 'format', 'Body', 'body'], ['turnIntoHeading', 'heading', 'Heading', 'heading'],
  ['turnIntoSubheading', 'subheading', 'Subheading', 'subheading'], ['turnIntoMath', 'mathBlock', 'Math', 'math'],
  ['turnIntoCode', 'codeBlock', 'Code', 'code'], ['turnIntoBullets', 'bullets', 'Bullets', 'bullets'],
  ['turnIntoNumbers', 'numbers', 'Numbers', 'numbers'], ['toggleBlockAlignment', 'center', 'Center'],
]
const inserts: Control[] = [['insertTable', 'table', 'Table'], ['photo', 'photo', 'Photo'], ['insertImage', 'web', 'Web Image']]
const tableTools: Control[] = [
  addRow, addColumn, ['deleteTableRow', 'removeRow', 'Delete row'], ['deleteTableColumn', 'removeColumn', 'Delete column'],
]

const colors = ['Yellow', 'Green', 'Blue', 'Pink', 'Purple'] as const

const symbols: [string, string][] = [
  ['α', 'alpha'], ['β', 'beta'], ['γ', 'gamma'], ['δ', 'delta'], ['ε', 'epsilon'], ['θ', 'theta'],
  ['λ', 'lambda'], ['μ', 'mu'], ['π', 'pi'], ['σ', 'sigma'], ['φ', 'phi'], ['ω', 'omega'],
  ['Δ', 'Delta'], ['Ω', 'Omega'], ['∫', 'int_(|)^(|)'], ['∂', 'del'], ['∞', 'oo'], ['→', '->'],
  ['≤', '<='], ['≥', '>='], ['≠', '!='], ['±', '+-'], ['×', 'xx'], ['∈', 'in'],
]

const control = ([action, name, title]: Control) =>
  `<button type="button" data-action="${action}" aria-label="${title}">${icon(name)}</button>`
const tile = ([action, name, title, style]: typeof blocks[number]) =>
  `<button type="button" data-action="${action}"${style ? ` data-style="${style}"` : ''}>${icon(name)}<span>${title}</span></button>`

// Stands in for the keyboard shortcuts on touchscreens. The left button is about the block that holds the cursor,
// and the rest about what goes inside it.
export function mountFormatBar(editor: () => EditorView | undefined) {
  const root = document.querySelector<HTMLElement>('#format-tools')!
  root.innerHTML = `
    <div id="format-float">
      <div id="format-preview" aria-hidden="true" hidden></div>
      <div id="format-bar" role="toolbar" aria-label="Formatting">
        <button type="button" data-action="panel" class="format-block"></button>
        <div class="format-scroll">
          ${Object.entries(rows).map(([name, controls]) => `<div data-row="${name}">${(controls as Control[]).map(control).join('')}</div>`).join('')}
        </div>
        <div class="format-end">${control(['nextPlace', 'next', 'Next'])}<button type="button" data-action="done">Done</button></div>
      </div>
    </div>
    <section id="format-panel" aria-label="Block">
      <header><h2></h2>${control(['closePanel', 'close', 'Close'])}</header>
      <div class="format-tiles" data-tiles="blocks">${blocks.map(tile).join('')}</div>
      <div class="format-tiles" data-tiles="table">${tableTools.map(tile).join('')}</div>
      <h3>Insert</h3>
      <div class="format-tiles">${inserts.map(tile).join('')}</div>
    </section>
    <div id="format-menu" role="menu" hidden></div>
    <input type="file" accept="image/*" multiple hidden>
    <textarea class="format-relay" tabindex="-1" aria-hidden="true"></textarea>`
  const float = root.querySelector<HTMLElement>('#format-float')!
  const preview = root.querySelector<HTMLElement>('#format-preview')!
  const scroller = root.querySelector<HTMLElement>('.format-scroll')!
  const blockButton = root.querySelector<HTMLElement>('.format-block')!
  const heading = root.querySelector('h2')!
  const menu = root.querySelector<HTMLElement>('#format-menu')!
  const picker = root.querySelector('input')!
  const relay = root.querySelector('textarea')!
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-action]')]
  let blockName = ''
  let source: string | null = null
  let frame = 0

  picker.onchange = () => {
    const view = editor()
    if (view) insertPhotos(view, Array.from(picker.files ?? []))
    // Otherwise picking the same photo again would go unnoticed.
    picker.value = ''
  }

  function run(command: Command) {
    const view = editor()
    if (view && command(view.state, view.dispatch, view) && !document.querySelector('dialog[open]')) view.focus()
  }

  function openMenu(anchor: HTMLElement, kind: 'colors' | 'symbols', items: { label: string; content: string; command: Command }[]) {
    menu.dataset.kind = kind
    menu.replaceChildren(...items.map(({ label, content, command }) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.setAttribute('aria-label', label)
      item.innerHTML = content
      item.onclick = () => {
        menu.hidden = true
        run(command)
      }
      return item
    }))
    menu.hidden = false
    const rect = anchor.getBoundingClientRect()
    const bounds = root.getBoundingClientRect()
    const left = rect.left + rect.width / 2 - bounds.left - menu.offsetWidth / 2
    menu.style.left = Math.max(12, Math.min(left, bounds.width - menu.offsetWidth - 12)) + 'px'
    menu.style.bottom = bounds.bottom - rect.top + 8 + 'px'
  }

  // The panel takes the keyboard's place while the note keeps its selection.
  function showPanel(open: boolean) {
    document.body.classList.toggle('format-open', open)
    const view = editor()
    if (!view) return
    // iOS follows this change live. Blurring to force it would keep the keyboard from coming back.
    view.dom.inputMode = open ? 'none' : 'text'
    view.focus()
    // Settle at the bottom now; the viewport only reports its new size once the keyboard is gone.
    if (open) document.body.style.removeProperty('--visible-height')
    update()
  }

  function act(action: Action, button: HTMLElement) {
    if (action === 'panel' || action === 'closePanel') showPanel(action === 'panel')
    else if (action === 'photo') picker.click()
    else if (action === 'symbols') {
      openMenu(button, 'symbols', symbols.map(([mark, name]) =>
        ({ label: name.replace(/_.*/, ''), content: mark, command: insertTemplate(name) })))
    } else {
      run(tools[action])
      // The usual color goes on at once. The others wait here in case it should have been different.
      if (action === 'toggleHighlight' && activeFormats(editor()!.state).has(action)) {
        openMenu(button, 'colors', colors.map(color => ({
          label: color, content: `<span class="format-dot" data-color="${color.toLowerCase()}"></span>`,
          command: commands[`highlight${color}`],
        })))
      }
    }
    // A new kind of block is there to be typed in.
    if (button.closest('.format-tiles') && (button.dataset.style || !button.closest('[data-tiles]'))) showPanel(false)
  }

  // Taking focus from the note would close the on-screen keyboard.
  root.onmousedown = event => event.preventDefault()
  root.onclick = event => {
    const button = (event.target as Element).closest<HTMLElement>('[data-action]')
    if (button && button.getAttribute('aria-disabled') !== 'true') act(button.dataset.action as Action, button)
  }
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target as Node)) menu.hidden = true
  })

  function update() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const view = editor()
      if (!view) return
      // A version from another device replaces the editor, and with it this setting.
      if (document.body.classList.contains('format-open')) view.dom.inputMode = 'none'
      const { state } = view
      const active = activeFormats(state)
      const style = blockStyle(state)
      const context = formatContext(state)
      for (const button of buttons) {
        const action = button.dataset.action as Action
        const available = !(action in tools) || tools[action as Tool](state, undefined, view)
        button.setAttribute('aria-disabled', String(!available))
        button.setAttribute('aria-pressed', String(button.dataset.style ? button.dataset.style === style : active.has(action as never)))
      }
      root.dataset.list = String(style === 'bullets' || style === 'numbers')
      const tile = blocks.find(block => block[3] === style)
      const [, name, label] = tile ?? (context === 'table' ? inserts[0]
        : (state.selection as NodeSelection).node?.type.name === 'image' ? inserts[1] : ['', 'format', style === 'title' ? 'Title' : 'Mixed'] as const)
      if (label !== blockName) {
        blockName = label
        blockButton.innerHTML = icon(name) + icon('chevron')
        blockButton.setAttribute('aria-label', `${label}. Change or insert a block`)
      }
      heading.textContent = context === 'table' ? 'Table' : style === 'title' ? 'Title' : 'Turn Into'
      showPreview(context === 'formula' ? state.selection.$from.parent : null)
      correctTyping(view, context === 'text' || context === 'table')
      if (root.dataset.context !== context) {
        root.dataset.context = context
        scroller.scrollLeft = 0
        menu.hidden = true
      }
    })
  }

  // Autocorrect and automatic capitals would rewrite code and formulas.
  function correctTyping(view: EditorView, on: boolean) {
    const { dom } = view
    if (view.composing || dom.getAttribute('autocorrect') === (on ? 'on' : 'off')) return
    dom.setAttribute('autocorrect', on ? 'on' : 'off')
    dom.setAttribute('autocapitalize', on ? 'sentences' : 'none')
    if (!view.hasFocus()) return
    // iOS reads these settings only when focus arrives from another field.
    relay.focus({ preventScroll: true })
    view.focus()
  }

  // The note shows a formula's source while it is being edited, so its result goes above the bar.
  function showPreview(formula: NoteNode | null) {
    const next = formula && formula.textContent
    if (next === source) return
    const height = float.offsetHeight
    source = next
    preview.hidden = next === null
    if (next === null) return
    preview.dataset.empty = String(!next.trim())
    if (!next.trim()) preview.textContent = 'Your formula appears here'
    else try {
      preview.innerHTML = renderMath(next, !formula!.isInline)
    } catch {
      // Keep the last good result until the formula can be read again.
    }
    // The strip can grow over the line being typed.
    const view = editor()
    if (view && float.offsetHeight > height) view.dispatch(view.state.tr.scrollIntoView())
  }

  document.querySelector('#editor')!.addEventListener('focusout', () => {
    // Focus may be on its way straight back to the note.
    setTimeout(() => {
      if (editor()?.hasFocus() || document.querySelector('dialog[open]')) return
      menu.hidden = true
      if (!document.body.classList.contains('format-open')) return
      document.body.classList.remove('format-open')
      const view = editor()
      if (view) view.dom.inputMode = 'text'
    })
  })

  document.querySelector('#editor')!.addEventListener('beforeinput', () => { menu.hidden = true })

  // iOS slides the keyboard over the page instead of shrinking it.
  const viewport = window.visualViewport
  function fit() {
    document.body.style.setProperty('--visible-height', viewport!.height + 'px')
    document.body.style.setProperty('--visible-top', viewport!.offsetTop + 'px')
  }
  viewport?.addEventListener('resize', fit)
  viewport?.addEventListener('scroll', fit)
  update()
  return { update }
}
