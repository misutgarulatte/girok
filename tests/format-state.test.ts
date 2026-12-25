import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState, TextSelection } from 'prosemirror-state'
import type { Command } from 'prosemirror-state'
import { commands } from '../src/commands.ts'
import type { CommandName } from '../src/commands.ts'
import { editorPlugins } from '../src/editor.ts'
import { activeFormats, blockStyle, formatContext } from '../src/format-state.ts'
import { schema } from '../src/schema.ts'
import { plainTyping, touchCommands, turnInto } from '../src/touch-commands.ts'

const { nodes } = schema
function editor(...blocks: Parameters<typeof nodes.doc.create>[1][]) {
  let state = EditorState.create({ schema, plugins: editorPlugins(),
    doc: nodes.doc.create(null, [nodes.title.create(), ...blocks] as never) })
  return {
    get state() { return state },
    apply(command: Command) { return command(state, tr => { state = state.apply(tr) }) },
    run(name: CommandName) { return this.apply(commands[name]) },
    select(from: number, to = from) { state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to))) },
  }
}
const paragraph = (text: string) => nodes.paragraph.create(null, text ? schema.text(text) : null)

test('styles show as on exactly when their command would turn them off', () => {
  const e = editor(paragraph('some words'))
  e.select(3, 7)
  for (const name of ['toggleBold', 'toggleItalic', 'toggleHighlight', 'toggleInlineCode', 'toggleBlockAlignment'] as const) {
    assert.ok(!activeFormats(e.state).has(name), name)
    e.run(name)
    assert.ok(activeFormats(e.state).has(name), name)
    e.run(name)
    assert.ok(!activeFormats(e.state).has(name), name)
  }
  e.run('toggleBold')
  e.select(3, 10)
  assert.ok(!activeFormats(e.state).has('toggleBold'), 'partly bold text is not bold')
})

test('a style chosen before typing shows as on', () => {
  const e = editor(paragraph('word'))
  e.select(7)
  e.run('toggleBold')
  assert.ok(activeFormats(e.state).has('toggleBold'))
})

test('every kind of block turns into every other, keeping its text', () => {
  const styles = ['body', 'heading', 'subheading', 'bullets', 'numbers', 'code', 'math'] as const
  for (const first of styles) for (const second of styles) {
    const e = editor(paragraph('word'))
    e.select(5)
    assert.ok(e.apply(turnInto(first)), first)
    assert.equal(blockStyle(e.state), first)
    assert.ok(e.apply(turnInto(second)), `${first} to ${second}`)
    assert.equal(blockStyle(e.state), second, `${first} to ${second}`)
    assert.equal(e.state.doc.child(1).textContent, 'word')
    assert.equal(e.state.doc.childCount, 2)
  }
  const e = editor(paragraph('word'))
  e.select(1)
  assert.equal(blockStyle(e.state), 'title')
  assert.ok(!e.apply(turnInto('code')), 'the title stays a title')
})

test('the bar follows the place of the cursor', () => {
  const e = editor(paragraph('one'))
  e.select(4)
  assert.equal(formatContext(e.state), 'text')
  e.run('toggleInlineMath')
  assert.equal(formatContext(e.state), 'formula')
  assert.ok(activeFormats(e.state).has('toggleInlineMath'))
  assert.ok(e.apply(touchCommands.done))
  assert.equal(formatContext(e.state), 'text')
  assert.equal(e.state.doc.child(1).textContent, 'one')
  assert.equal(e.state.doc.child(1).childCount, 1, 'an empty formula is dropped')
  e.run('insertTable')
  assert.equal(formatContext(e.state), 'table')
  assert.equal(blockStyle(e.state), null)
  e.run('toggleInlineMath')
  assert.equal(formatContext(e.state), 'formula')
  const code = editor(paragraph('one'))
  code.select(4)
  code.run('toggleCodeBlock')
  assert.equal(formatContext(code.state), 'code')
  code.apply(touchCommands.done)
  assert.equal(blockStyle(code.state), 'body')
})

test('formula buttons leave the cursor in the next blank', () => {
  const e = editor(paragraph(''))
  e.select(3)
  e.run('toggleBlockMath')
  const type = (text: string) => e.apply((state, dispatch) => (dispatch?.(state.tr.insertText(text)), true))
  const source = () => e.state.doc.child(1).textContent
  e.apply(touchCommands.fraction)
  type('a')
  e.apply(touchCommands.nextPlace)
  type('b')
  e.apply(touchCommands.nextPlace)
  assert.equal(source(), '(a)/(b)')
  assert.ok(!e.apply(touchCommands.nextPlace), 'nothing is left to move to')
  type('x')
  e.apply(touchCommands.sum)
  type('i=1')
  e.apply(touchCommands.nextPlace)
  type('n')
  e.apply(touchCommands.nextPlace)
  assert.equal(source(), '(a)/(b)x sum_(i=1)^(n)', 'a name stays apart from the letter before it')
})

test('Next goes through the places that are left, then leaves', () => {
  const next = touchCommands.nextOrLeave
  const formula = editor(paragraph(''))
  formula.select(3)
  formula.run('toggleInlineMath')
  formula.apply(touchCommands.fraction)
  formula.apply(next)
  assert.equal(formatContext(formula.state), 'formula', 'the denominator is still to fill')
  formula.apply(next)
  assert.equal(formatContext(formula.state), 'formula', 'the closing bracket comes first')
  formula.apply(next)
  assert.equal(formatContext(formula.state), 'text')
  assert.equal(formula.state.doc.childCount, 2, 'an inline formula stays in its line')

  const code = editor(paragraph('a'))
  code.select(4)
  code.run('toggleCodeBlock')
  code.apply(touchCommands.braces)
  code.apply(next)
  assert.equal(formatContext(code.state), 'code')
  code.apply(next)
  assert.equal(blockStyle(code.state), 'body')
  assert.equal(code.state.doc.child(1).textContent, 'a{}')
  assert.equal(code.state.doc.childCount, 3, 'a line is added below')

  const lines = editor(paragraph('if (x) {\n\nf()\n}'))
  lines.select(12)
  lines.run('toggleCodeBlock')
  lines.select(12)
  lines.apply(next)
  assert.equal(formatContext(lines.state), 'code')
  assert.equal(lines.state.selection.$from.parentOffset, 'if (x) {\n\nf()\n}'.length, 'the bracket on a later line comes first')
  lines.apply(next)
  assert.equal(blockStyle(lines.state), 'body')

  const table = editor(paragraph(''))
  table.select(3)
  table.run('insertTable')
  const rows = () => {
    let count = 0
    table.state.doc.descendants(node => { if (node.type === nodes.table_row) count++ })
    return count
  }
  for (let cell = 1; cell < 4; cell++) {
    table.apply(next)
    assert.equal(formatContext(table.state), 'table')
  }
  table.apply(next)
  assert.equal(blockStyle(table.state), 'body')
  assert.equal(rows(), 2, 'no row is added')
})

test('formula and code buttons wrap selected text', () => {
  const e = editor(paragraph('a+b'))
  assert.ok(!e.apply(touchCommands.fraction), 'they need a formula or code')
  e.select(4)
  e.run('toggleBlockMath')
  e.select(3, 6)
  e.apply(touchCommands.power)
  assert.equal(e.state.doc.child(1).textContent, '(a+b)^()')
  assert.equal(e.state.selection.from, 3 + '(a+b)^('.length)
  const code = editor(paragraph('a\nb'))
  code.select(3)
  code.run('toggleCodeBlock')
  code.select(3, 4)
  code.apply(touchCommands.quotes)
  assert.equal(code.state.doc.child(1).textContent, '"a"\nb')
  assert.equal(code.state.selection.from, 6)
  assert.ok(!code.apply(touchCommands.nextPlace), 'it stays on the line')
})

test('typing in code and formulas stays plain', () => {
  const e = editor(paragraph('x'))
  e.select(4)
  const handle = plainTyping.props.handleTextInput!
  const type = (text: string, from = e.state.selection.from) => handle.call(plainTyping,
    { state: e.state, dispatch: (tr: typeof e.state.tr) => e.apply((_, dispatch) => (dispatch?.(tr), true)) } as never,
    from, e.state.selection.to, text, () => e.state.tr)
  assert.ok(!type('“'), 'ordinary text keeps curly quotes')
  e.run('toggleCodeBlock')
  assert.ok(type('“'))
  assert.equal(e.state.doc.child(1).textContent, 'x"')
  assert.ok(type('—', 4))
  assert.equal(e.state.doc.child(1).textContent, 'x--')
  assert.ok(!type('a'))
  e.apply(touchCommands.parentheses)
  assert.ok(type(')'), 'steps over the bracket that is already there')
  assert.equal(e.state.doc.child(1).textContent, 'x--()')
  assert.ok(!type(')'))
})
