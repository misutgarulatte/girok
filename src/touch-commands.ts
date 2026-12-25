import { Plugin, TextSelection } from 'prosemirror-state'
import type { Command, EditorState, Transaction } from 'prosemirror-state'
import { commands } from './commands.ts'
import type { CommandName } from './commands.ts'
import { blockStyle, formatContext } from './format-state.ts'
import type { BlockStyle } from './format-state.ts'

// Editing steps that a hardware keyboard covers with arrow keys and shortcuts.

function sourceSelection(state: EditorState) {
  const { $from, $to } = state.selection
  return state.selection instanceof TextSelection && $from.parent.type.spec.code && $from.sameParent($to) ? $from.parent : null
}

// Each "|" marks a place to type. Selected text fills the first one.
export const insertTemplate = (template: string, aroundSelection = template): Command => (state, dispatch) => {
  const source = sourceSelection(state)
  if (!source) return false
  if (!dispatch) return true
  const { from, to, $from, empty } = state.selection
  const [before, ...rest] = (empty ? template : aroundSelection).split('|')
  // Letters run together would read as one name, as in "asum".
  const gap = source.type.name !== 'code_block' && /^[a-z]/i.test(before) &&
    /[a-z]$/i.test(source.textContent.slice(0, $from.parentOffset)) ? ' ' : ''
  const selected = rest.length ? state.doc.textBetween(from, to) : ''
  const start = gap + before
  const text = start + selected + rest.join('')
  const next = selected ? start.length + selected.length + rest[0].length : start.length
  const tr = state.tr.insertText(text, from, to)
  dispatch(tr.setSelection(TextSelection.create(tr.doc, from + next)).scrollIntoView())
  return true
}

// Steps past the closing bracket, and into the next pair of a fraction or sum.
const nextPlace: Command = (state, dispatch, view) => {
  const context = formatContext(state)
  if (context === 'table') return commands.nextTableCell(state, dispatch, view)
  const source = sourceSelection(state)
  if (!source) return false
  const { $to, to } = state.selection
  let rest = source.textContent.slice($to.parentOffset)
  if (context === 'code') rest = rest.split('\n', 1)[0]
  const stop = (context === 'code' ? /[)\]}"'`]/ : /[)\]}](?:[/^_]\()?/).exec(rest)
  const distance = stop ? stop.index + stop[0].length : rest.length
  if (!distance) return false
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, to + distance)).scrollIntoView())
  return true
}

const done: Command = (state, dispatch, view) => {
  if (formatContext(state) !== 'formula') return commands.continueAfterBlock(state, dispatch, view)
  // An inline formula left empty goes away.
  const { parent } = state.selection.$from
  return commands[parent.isInline && !parent.content.size ? 'toggleInlineMath' : 'commitMath'](state, dispatch, view)
}

// The place after the bracket that closes the code around the cursor, which can be some lines below.
function closingBracket(state: EditorState) {
  const source = formatContext(state) === 'code' && sourceSelection(state)
  if (!source) return null
  const { $to, to } = state.selection
  let open = 0
  for (const { 0: bracket, index } of source.textContent.slice($to.parentOffset).matchAll(/[()[\]{}]/g)) {
    if ('([{'.includes(bracket)) open++
    else if (open) open--
    else return to + index + 1
  }
  return null
}

// The iPhone app's one button for moving on: through the places that are left, then out onto the line below.
const nextOrLeave: Command = (state, dispatch, view) => {
  let step: Transaction | undefined
  // From a table's last cell, moving on would add a row.
  if (nextPlace(state, tr => { step = tr }, view) && step && !step.docChanged) {
    dispatch?.(step)
    return true
  }
  const bracket = closingBracket(state)
  if (bracket) {
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, bracket)).scrollIntoView())
    return true
  }
  return done(state, dispatch, view)
}

const styleCommands: Record<Exclude<BlockStyle, 'title' | 'body'>, CommandName> = {
  heading: 'toggleHeading', subheading: 'toggleSubheading', bullets: 'toggleBulletList', numbers: 'toggleOrderedList',
  code: 'toggleCodeBlock', math: 'toggleBlockMath',
}

// Goes straight from any style to any other. The commands themselves only toggle to and from body text.
export const turnInto = (style: Exclude<BlockStyle, 'title'>): Command => (state, dispatch, view) => {
  const steps: Transaction[] = []
  // Checking whether a button applies happens on every edit, so the last step isn't carried out just for that.
  const run = (command: Command, last = false) => command(state, last && !dispatch ? undefined : tr => {
    steps.push(tr)
    state = state.apply(tr)
  }, view)
  if (state.selection.$from.parent.type.name === 'math_inline') run(done)
  const current = blockStyle(state)
  if (current === 'title') return false
  if (current !== style) {
    const target = style === 'body' ? null : commands[styleCommands[style]]
    if (!target || !run(target, true)) {
      if (!current || current === 'body' || !run(commands[styleCommands[current]], !target)) return false
      if (target && !run(target, true)) return false
    }
  }
  if (dispatch) steps.forEach(tr => dispatch(tr))
  return true
}

export const touchCommands = {
  nextPlace, done, nextOrLeave,
  fraction: insertTemplate('(|)/(|)'),
  power: insertTemplate('^(|)', '(|)^(|)'),
  subscript: insertTemplate('_(|)', '(|)_(|)'),
  root: insertTemplate('sqrt(|)'),
  sum: insertTemplate('sum_(|)^(|)'),
  parentheses: insertTemplate('(|)'),
  braces: insertTemplate('{|}'),
  brackets: insertTemplate('[|]'),
  quotes: insertTemplate('"|"'),
  equals: insertTemplate('='),
  semicolon: insertTemplate(';'),
  codeTab: insertTemplate('\t'),
  turnIntoBody: turnInto('body'),
  turnIntoHeading: turnInto('heading'),
  turnIntoSubheading: turnInto('subheading'),
  turnIntoBullets: turnInto('bullets'),
  turnIntoNumbers: turnInto('numbers'),
  turnIntoCode: turnInto('code'),
  turnIntoMath: turnInto('math'),
} satisfies Record<string, Command>

const plain: Record<string, string> = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '—': '--', '–': '-', '…': '...' }
const openers: Record<string, string> = { ')': '(', ']': '[', '}': '{', '"': '"' }
const count = (text: string, character: string) => text.split(character).length - 1

// Phone keyboards type curly quotes and long dashes, which break code and formulas.
export const plainTyping = new Plugin({
  props: {
    handleTextInput(view, from, to, typed) {
      const { state } = view
      const $from = state.doc.resolve(from)
      const { parent } = $from
      const source = parent.type.spec.code
      if (!source && !state.schema.marks.code.isInSet(state.storedMarks ?? $from.marks())) return false
      const text = typed.replace(/[“”„‘’—–…]/g, character => plain[character])
      const opener = openers[text]
      // Typing the bracket that a button already added steps over it.
      if (source && opener && from === to && parent.textContent[$from.parentOffset] === text &&
          (opener === text ? count(parent.textContent, text) % 2 === 0
            : count(parent.textContent, text) >= count(parent.textContent, opener))) {
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)).scrollIntoView())
        return true
      }
      if (text === typed) return false
      view.dispatch(state.tr.insertText(text, from, to).scrollIntoView())
      return true
    },
  },
})
