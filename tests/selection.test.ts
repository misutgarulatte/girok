import assert from 'node:assert/strict'
import test from 'node:test'
import { AllSelection, EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import type { Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { CellSelection } from 'prosemirror-tables'
import { schema } from '../src/schema.ts'
import { editorPlugins } from '../src/editor.ts'
import { commands } from '../src/commands.ts'
import { NoteBodySelection } from '../src/selection.ts'

const n = schema.nodes
const p = (text = '') => n.paragraph.create(null, text ? schema.text(text) : null)
function editor(blocks: ReturnType<typeof p>[]) {
  let state = EditorState.create({ schema, plugins: editorPlugins(),
    doc: n.doc.create(null, [n.title.create(null, schema.text('Title')), ...blocks]) })
  const view = { get state() { return state },
    dispatch(tr: Transaction) { state = state.apply(tr) } } as unknown as EditorView
  return {
    view,
    get state() { return state },
    dispatch: view.dispatch,
    select(text: string, offset = 0, length = 0) {
      let pos = -1
      state.doc.descendants((node, start) => {
        if (node.inlineContent && node.textContent === text) pos = start + 1
      })
      assert.ok(pos >= 0)
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos + offset, pos + offset + length)))
    },
    expand() {
      const event = { key: 'a', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false } as KeyboardEvent
      assert.equal(state.plugins.some(plugin => plugin.props.handleKeyDown?.call(plugin, view, event)), true)
      return state.selection
    },
  }
}

test('paragraph → body excluding title → entire note; repeated select-all stays at entire note', () => {
  const e = editor([p('first'), p('second')])
  e.select('first', 2)
  let sel = e.expand()
  assert.ok(sel instanceof TextSelection)
  assert.equal(sel.content().content.textBetween(0, sel.content().content.size), 'first')
  sel = e.expand()
  assert.ok(sel instanceof NoteBodySelection)
  assert.equal(sel.from, e.state.doc.firstChild!.nodeSize)
  assert.equal(sel.to, e.state.doc.content.size)
  assert.equal(sel.content().content.textBetween(0, sel.content().content.size, '\n'), 'first\nsecond')
  assert.ok(e.expand() instanceof AllSelection)
  assert.ok(e.expand() instanceof AllSelection)
})

test('list selection expands through the item and list before the two note levels', () => {
  const list = n.ordered_list.create(null, n.list_item.create({ indent: 1 }, schema.text('indented')))
  const e = editor([list, p('after')])
  e.select('indented', 2)
  assert.ok(e.expand() instanceof TextSelection)
  for (const type of ['list_item', 'ordered_list']) {
    const sel = e.expand()
    assert.ok(sel instanceof NodeSelection)
    assert.equal(sel.node.type.name, type)
  }
  assert.ok(e.expand() instanceof NoteBodySelection)
  assert.ok(e.expand() instanceof AllSelection)
})

function table(empty = false) {
  return n.table.create(null, [0, 1].map(row => n.table_row.create(null,
    [0, 1].map(col => n.table_cell.create(null, empty ? null : schema.text(`${row},${col}`))))))
}

test('cell text → cell → table → body → entire note, including empty cells', () => {
  for (const empty of [false, true]) {
    const e = editor([table(empty)])
    e.select(empty ? '' : '1,1', empty ? 0 : 1)
    if (!empty) assert.ok(e.expand() instanceof TextSelection)
    let sel = e.expand()
    assert.ok(sel instanceof CellSelection)
    assert.equal(sel.ranges.length, 1)
    sel = e.expand()
    assert.ok(sel instanceof CellSelection)
    assert.equal(sel.ranges.length, 4)
    assert.ok(e.expand() instanceof NoteBodySelection)
    assert.ok(e.expand() instanceof AllSelection)
  }
})

test('existing multi-cell and cross-paragraph selections only grow', () => {
  const e = editor([table(), p('last')])
  const cells: number[] = []
  e.state.doc.descendants((node, pos) => { if (node.type === n.table_cell) cells.push(pos) })
  e.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc, cells[0], cells[1])))
  const sel = e.expand()
  assert.ok(sel instanceof CellSelection)
  assert.equal(sel.ranges.length, 4)
  assert.ok(e.expand() instanceof NoteBodySelection)
  const text = editor([p('one'), p('two'), p('three')])
  text.dispatch(text.state.tr.setSelection(TextSelection.create(text.state.doc, 9, 15)))
  assert.ok(text.expand() instanceof NoteBodySelection)
})

test('code/math source and inline math expand to enclosing content', () => {
  for (const type of ['code_block', 'math_block']) {
    const e = editor([n[type].create(null, schema.text('source')), p('other')])
    e.select('source', 1)
    assert.ok(e.expand() instanceof TextSelection)
    assert.equal(e.state.selection.$from.parent.type.name, type)
    assert.ok(e.expand() instanceof NoteBodySelection)
    assert.ok(e.expand() instanceof AllSelection)
  }
  const e = editor([n.paragraph.create(null, [schema.text('prefix '), n.math_inline.create(null, schema.text('x+1'))])])
  e.select('x+1', 1)
  e.expand()
  assert.equal(e.state.selection.$from.parent.type, n.math_inline)
  e.expand()
  assert.equal(e.state.selection.$from.parent.type, n.paragraph)
  assert.ok(e.expand() instanceof NoteBodySelection)
})

test('title selection grows to the entire note without discarding the title', () => {
  for (const blocks of [[], [p('body')]]) {
    const e = editor(blocks)
    e.select('Title', 2)
    assert.ok(e.expand() instanceof TextSelection)
    assert.ok(e.expand() instanceof AllSelection)
  }
})

test('body selection copies, deletes, replaces, and restores with undo while preserving title', () => {
  const e = editor([p('body'), table()])
  e.select('body')
  e.expand()
  e.expand()
  const body = e.state.selection
  assert.ok(body instanceof NoteBodySelection)
  assert.equal(body.content().content.childCount, 2)
  assert.ok(body.getBookmark().resolve(e.state.doc).eq(body))
  e.dispatch(e.state.tr.deleteSelection())
  assert.equal(e.state.doc.childCount, 1)
  assert.equal(e.state.doc.firstChild!.textContent, 'Title')
  commands.undo(e.state, e.dispatch)
  assert.ok(e.state.selection instanceof NoteBodySelection)
  assert.equal(e.state.doc.childCount, 3)
  e.dispatch(e.state.tr.insertText('replacement'))
  assert.equal(e.state.doc.firstChild!.textContent, 'Title')
  assert.equal(e.state.doc.child(1).textContent, 'replacement')
})

test('moving the cursor resets expansion; expansion does not modify history', () => {
  const e = editor([p('one'), p('two')])
  e.select('one')
  e.expand()
  assert.ok(e.expand() instanceof NoteBodySelection)
  e.select('two', 1)
  assert.ok(e.expand() instanceof TextSelection)
  assert.equal(commands.undo(e.state), false)
})

test('backward paragraph and table selections advance without repeating the same scope', () => {
  const e = editor([p('body'), table()])
  e.select('body', 4, -4)
  assert.ok(e.expand() instanceof NoteBodySelection)
  const cells: number[] = []
  e.state.doc.descendants((node, pos) => { if (node.type === n.table_cell) cells.push(pos) })
  e.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc, cells[3], cells[0])))
  assert.ok(e.expand() instanceof NoteBodySelection)
})
