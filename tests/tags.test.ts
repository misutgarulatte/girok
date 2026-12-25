import { editorKeymaps } from '../src/keymaps.ts'
import { commands } from '../src/commands.ts'
import { history, undo } from 'prosemirror-history'
import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState, TextSelection } from 'prosemirror-state'
import { schema } from '../src/schema.ts'
import { finishTags, tagCompletion, tagsIn, tagNames, tagSuggestions } from '../src/tags.ts'
import type { EditorView } from 'prosemirror-view'

const n = schema.nodes
const text = (value: string) => schema.text(value)
test('tags include headings, formatted text, cells and lists, and exclude code, math, links and titles', () => {
  const doc = n.doc.create(null, [
    n.title.create(null, text('#title')), n.heading.create(null, text('#heading')),
    n.heading.create({ level: 2 }, text('#subheading')),
    n.code_block.create(null, text('#code')), n.math_block.create(null, text('#math')),
    n.paragraph.create(null, [text('(#기도-'), schema.text('모임', [schema.marks.strong.create()]),
      text(') https://example.com/#frag '), schema.text('#code', [schema.marks.code.create()]),
      n.math_inline.create(null, text('#formula')), n.link.create({ label: '#link', href: 'https://example.com' })]),
    n.bullet_list.create(null, n.list_item.create(null, text('#list'))),
    n.table.create(null, n.table_row.create(null, [n.table_header.create(null, text('#header')),
      n.table_cell.create(null, text('#cell #기도-모임'))])),
  ])
  const committed = finishTags(EditorState.create({ doc }).tr).doc
  const tags = tagsIn(committed)
  assert.deepEqual(tagNames(tags), ['#heading', '#subheading', '#기도-모임', '#list', '#header', '#cell'])
  for (const tag of tags) assert.equal(committed.textBetween(tag.from, tag.to), tag.text)
})

test('only a sole completion consumes Enter, leaving Tab, exact tags and IME alone', () => {
  const doc = n.doc.create(null, [n.title.create(), n.paragraph.create(null, text('#dpl'))])
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, doc.content.size - 1) })
  assert.equal(tagCompletion(state, []), null)
  const names = ['#deep-learning', '#deploy']
  const plugin = tagSuggestions(() => names)
  const view = { get state() { return state }, updateState() {}, dispatch(tr) { state = state.apply(tr) } } as EditorView
  const press = (key: string, isComposing = false) =>
    plugin.props.handleKeyDown!.call(plugin, view, { key, isComposing } as KeyboardEvent)
  assert.equal(press('Enter'), false)
  state = state.apply(state.tr)
  assert.equal(press('Tab'), false)
  names.pop()
  state = state.apply(state.tr)
  assert.equal(press('Enter', true), false)
  assert.equal(press('Enter'), true)
  assert.equal(state.doc.lastChild!.textContent, '#deep-learning')
  assert.equal(press('Enter'), false)
})

test('drafts stay plain, separated words commit, and Backspace deletes an atom in one undoable edit', () => {
  const doc = n.doc.create(null, [n.title.create(), n.paragraph.create()])
  const plugin = tagSuggestions(() => [])
  let state = EditorState.create({ doc, plugins: [plugin, history()], selection: TextSelection.create(doc, 3) })
  const view = { get state() { return state }, endOfTextblock: () => false,
    dispatch(tr) { state = state.apply(tr) } } as EditorView
  const backspace = () => editorKeymaps().some(keys =>
    keys.props.handleKeyDown?.call(keys, view, { key: 'Backspace' } as KeyboardEvent))
  view.dispatch(state.tr.insertText('#기도_모임-2026'))
  assert.equal(backspace(), false)
  assert.deepEqual(tagsIn(state.doc), [])
  assert.equal(tagCompletion(state, []), null)
  view.dispatch(state.tr.insertText(' '))
  const saved = state.doc
  assert.deepEqual(tagNames(tagsIn(saved)), ['#기도_모임-2026'])
  assert.ok(schema.nodeFromJSON(saved.toJSON()).eq(saved))
  assert.equal(backspace(), false)
  view.dispatch(state.tr.delete(state.selection.from - 1, state.selection.from))
  assert.equal(backspace(), true)
  assert.equal(state.doc.lastChild!.textContent, '')
  assert.equal(undo(state, view.dispatch), true)
  assert.deepEqual(tagNames(tagsIn(state.doc)), ['#기도_모임-2026'])
})

test('moving away commits the draft and punctuation stays outside the tag', () => {
  const doc = n.doc.create(null, [n.title.create(), n.paragraph.create()])
  let state = EditorState.create({ doc, plugins: [tagSuggestions(() => [])], selection: TextSelection.create(doc, 3) })
  state = state.apply(state.tr.insertText('#café, #연구_1'))
  assert.deepEqual(tagNames(tagsIn(state.doc)), ['#café'])
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))
  assert.deepEqual(tagNames(tagsIn(state.doc)), ['#café', '#연구_1'])
  assert.equal(state.doc.lastChild!.child(1).text, ', ')
})

test('applying inline code to a committed tag keeps its text and removes it from the index', () => {
  const doc = n.doc.create(null, [n.title.create(), n.paragraph.create(null,
    n.tag.create({ label: '#topic' }))])
  let state = EditorState.create({ doc, plugins: [tagSuggestions(() => [])] })
  const [{ from, to }] = tagsIn(doc)
  state = state.apply(state.tr.addMark(from, to, schema.marks.code.create()))
  assert.deepEqual(tagNames(tagsIn(state.doc)), [])
  assert.equal(state.doc.lastChild!.firstChild!.type, n.text)
  assert.equal(state.doc.lastChild!.textContent, '#topic')
  assert.ok(schema.marks.code.isInSet(state.doc.lastChild!.firstChild!.marks))
})

test('bold, italic, and highlight skip a finished tag in a mixed selection', () => {
  const content = [text('Send '), schema.text('#invoice', [schema.marks.strong.create()]), text(' today')]
  const draft = n.doc.create(null, [n.title.create(), n.paragraph.create(null, content)])
  const doc = finishTags(EditorState.create({ doc: draft }).tr).doc
  for (const command of [commands.toggleBold, commands.toggleItalic, commands.toggleHighlight, commands.highlightPink]) {
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, 3, doc.content.size - 1) })
    assert.ok(command(state, tr => { state = state.apply(tr) }))
    const [before, tag, after] = state.doc.lastChild!.content.content
    assert.equal(before.marks.length, 1)
    assert.equal(after.marks.length, 1)
    assert.equal(tag.textContent, '#invoice')
    assert.equal(tag.marks.length, 0)
    assert.ok(tag.isLeaf)
  }
})
