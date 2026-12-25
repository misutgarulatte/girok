import assert from 'node:assert/strict'
import test from 'node:test'
import { AllSelection, EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import { Fragment, Slice } from 'prosemirror-model'
import type { Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { schema } from '../src/schema.ts'
import { editorPlugins } from '../src/editor.ts'
import { orderedNumbering } from '../src/list-commands.ts'
import { commands, highlightKey } from '../src/commands.ts'
import type { CommandName } from '../src/commands.ts'
import { tableContext } from '../src/table-commands.ts'
import { CellSelection, TableMap } from 'prosemirror-tables'

const { doc, title, paragraph, bullet_list, ordered_list, list_item } = schema.nodes
const p = (text = '') => paragraph.create(null, text ? schema.text(text) : null)
const item = (text = '', indent = 0) => list_item.create({ indent }, text ? schema.text(text) : null)

function editor(...blocks: ReturnType<typeof p>[]) {
  let noteFocused = false
  let atVisualEdge = true
  let state = EditorState.create({
    schema,
    doc: doc.create(null, [title.create(), ...blocks]),
    plugins: editorPlugins(),
  })
  const view = {
    get state() { return state },
    composing: false,
    endOfTextblock() { return atVisualEdge },
    nodeDOM() { return null },
    dom: {
      closest(selector: string) {
        return selector === 'main.note' ? { focus() { noteFocused = true } } : null
      },
    },
    dispatch(tr: Transaction) { state = state.apply(tr) },
    someProp() { return undefined },
  } as unknown as EditorView
  return {
    get state() { return state },
    get noteFocused() { return noteFocused },
    setVisualEdge(value: boolean) { atVisualEdge = value },
    can(name: CommandName) { return commands[name](state, undefined, view) },
    run(name: CommandName) { return commands[name](state, view.dispatch, view) },
    dispatch: view.dispatch,
    beforeInput(data: string, inputType = 'insertText') {
      let prevented = false
      const event = { inputType, data, isComposing: false,
        preventDefault() { prevented = true } } as unknown as InputEvent
      state.plugins.some(plugin => plugin.props.handleDOMEvents?.beforeinput?.call(plugin, view, event))
      return prevented
    },
    paste(slice: Slice) {
      for (const plugin of state.plugins) {
        if (plugin.props.transformPasted) slice = plugin.props.transformPasted.call(plugin, slice, view, false)
      }
      const handled = state.plugins.some(plugin => plugin.props.handlePaste?.call(plugin, view, {} as ClipboardEvent, slice))
      if (!handled) view.dispatch(state.tr.replaceSelection(slice))
    },
    selectPosition(from: number, to = from) {
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
    },
    selectCell(row: number, column: number) {
      const context = tableContext(state)!
      const pos = context.start + context.map.map[row * context.map.width + column] + 1
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos)))
    },
    select(text: string, offset = 0, length = 0) {
      let position = -1
      state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === text && position < 0) position = pos + 1 + offset
      })
      assert.ok(position >= 0)
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, position, position + length)))
    },
    key(key: string, metaKey = false, shiftKey = false, keyCode = 0, modifiers: Partial<KeyboardEvent> = {}) {
      const event = { key, metaKey, shiftKey, keyCode, ctrlKey: false, altKey: false, ...modifiers } as KeyboardEvent
      return state.plugins.some(plugin => plugin.props.handleKeyDown?.call(plugin, view, event))
    },
    type(text: string) {
      const { from, to } = state.selection
      const handled = state.plugins.some(plugin =>
        plugin.props.handleTextInput?.call(plugin, view, from, to, text, () => state.tr.insertText(text)),
      )
      if (!handled) view.dispatch(state.tr.insertText(text))
    },
  }
}

test('deleting across the title boundary preserves the title and first body paragraph', () => {
  const e = editor(paragraph.create(null, [
    schema.nodes.tag.create({ label: '#topic' }),
    schema.nodes.link.create({ label: 'Example', href: 'https://example.com' }),
  ]))
  e.selectPosition(1)
  e.type('Title')
  const before = e.state.doc
  assert.equal(e.key('Delete'), true)
  assert.equal(e.key('Backspace', false, false, 8, { ctrlKey: true, altKey: true }), true)
  assert.equal(e.key('d', false, false, 68, { ctrlKey: true }), true)
  assert.equal(e.beforeInput('', 'deleteContentForward'), true)
  assert.equal(e.beforeInput('', 'deleteWordForward'), true)
  e.selectPosition(before.firstChild!.nodeSize + 1)
  assert.equal(e.key('Backspace'), true)
  assert.equal(e.key('h', false, false, 72, { ctrlKey: true }), true)
  assert.equal(e.beforeInput('', 'deleteContentBackward'), true)
  assert.equal(e.beforeInput('', 'deleteSoftLineBackward'), true)
  assert.equal(e.state.doc, before)
})

test('Enter at the end of the title starts the body or reuses its first paragraph', () => {
  for (const body of [[], [p('body')]]) {
    const e = editor(...body)
    e.selectPosition(1)
    e.type('Title')
    assert.equal(e.key('Enter'), true)
    assert.equal(e.state.doc.childCount, 2)
    assert.equal(e.state.doc.firstChild!.textContent, 'Title')
    assert.equal(e.state.doc.child(1).textContent, body[0]?.textContent ?? '')
    assert.equal(e.state.selection.$from.parent, e.state.doc.child(1))
    assert.equal(e.state.selection.$from.parentOffset, 0)
  }
})

test('Enter splits a title into the body and replaces a title selection', () => {
  for (const [from, to] of [[1, 1], [3, 3], [3, 5], [3, 6]]) {
    const e = editor(p('body'))
    e.selectPosition(1)
    e.type('Title')
    e.selectPosition(from, to)
    assert.ok(e.run('enter'))
    assert.equal(e.state.doc.firstChild!.textContent, 'Title'.slice(0, from - 1))
    const suffix = 'Title'.slice(to - 1)
    assert.ok(e.state.doc.child(1).eq(p(suffix || 'body')))
    assert.equal(e.state.doc.childCount, suffix ? 3 : 2)
    assert.equal(e.state.selection.$head.parent, e.state.doc.child(1))
    assert.equal(e.state.selection.$head.parentOffset, 0)
    e.state.doc.check()
  }
})

test('tags survive heading and subheading conversion and a join into a subheading', () => {
  const tag = schema.nodes.tag.create({ label: '#topic' })
  const e = editor(paragraph.create(null, tag), paragraph.create(null, tag))
  e.select('#topic')
  assert.equal(e.run('toggleHeading'), true)
  assert.equal(e.run('toggleSubheading'), true)
  assert.equal(e.state.doc.child(1).firstChild!.type, tag.type)
  e.selectPosition(e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize + 1)
  assert.equal(e.key('Backspace'), true)
  assert.equal(e.state.doc.childCount, 2)
  assert.equal(e.state.doc.child(1).attrs.level, 2)
  assert.ok(e.state.doc.child(1).firstChild!.eq(tag))
  assert.ok(e.state.doc.child(1).lastChild!.eq(tag))
})

test('the heading shortcut toggles body formatting and is handled in the title', () => {
  const e = editor(p('body'))
  e.select('body', 2)
  assert.equal(e.key('H', true, true, 72), true)
  assert.equal(e.state.doc.child(1).type, schema.nodes.heading)
  assert.equal(e.state.doc.child(1).attrs.level, 1)
  assert.equal(e.key('H', true, true, 72), true)
  assert.ok(e.state.doc.child(1).eq(p('body')))
  assert.equal(e.state.selection.$from.parentOffset, 2)

  e.select('')
  const before = e.state.doc
  assert.equal(e.key('H', true, true, 72), true)
  assert.equal(e.state.doc, before)
})

test('block format toggles agree across shortcuts and commands in either selection order', () => {
  const { heading, code_block, math_block } = schema.nodes
  const formats = [
    { command: 'toggleHeading', key: 'H', keyCode: 72, type: heading, attrs: { level: 1, align: 'left' } },
    { command: 'toggleSubheading', key: 'J', keyCode: 74, type: heading, attrs: { level: 2, align: 'left' } },
    { command: 'toggleCodeBlock', key: ':', keyCode: 186, type: code_block, attrs: null },
    { command: 'toggleBlockMath', key: '?', keyCode: 191, type: math_block, attrs: null },
  ] as const
  for (const { command, key, keyCode, type, attrs } of formats) {
    for (const formattedFirst of [true, false]) {
      const formatted = type.create(attrs, schema.text('formatted'))
      const plain = p('plain')
      const blocks = formattedFirst ? [formatted, plain] : [plain, formatted]
      const e = editor(...blocks)
      const start = e.state.doc.firstChild!.nodeSize + 1
      const end = e.state.doc.content.size - 1
      e.selectPosition(formattedFirst ? start : end, formattedFirst ? end : start)

      assert.equal(e.key(key, true, true, keyCode), true, command)
      for (const index of [1, 2]) {
        assert.ok(e.state.doc.child(index).hasMarkup(type, attrs), command)
      }
      assert.equal(e.run(command), true, command)
      for (const index of [1, 2]) {
        assert.ok(e.state.doc.child(index).eq(p(blocks[index - 1].textContent)), command)
      }
    }
  }
})

test('plain-text block formats preserve inline formula source and line breaks', () => {
  const { math_inline, hard_break } = schema.nodes
  const content = [schema.text('a'), math_inline.create(null, schema.text('x+y')), hard_break.create(), schema.text('b')]
  for (const command of ['toggleCodeBlock', 'toggleBlockMath'] as const) {
    const e = editor(paragraph.create(null, content), bullet_list.create(null, list_item.create(null, content)))
    e.dispatch(e.state.tr.setSelection(new AllSelection(e.state.doc)))
    assert.equal(e.run(command), true)
    assert.equal(e.state.doc.child(1).textContent, 'ax+y\nb')
    assert.equal(e.state.doc.child(2).firstChild!.child(1).type, math_inline)
    assert.equal(e.run(command), true)
    assert.ok(e.state.doc.child(1).eq(paragraph.create(null, [schema.text('ax+y'), hard_break.create(), schema.text('b')])))
    e.state.doc.check()
  }
})

test('switching heading levels applies the new level before toggling back to a paragraph', () => {
  const e = editor(p('body'))
  e.select('body')
  assert.equal(e.run('toggleHeading'), true)
  assert.equal(e.state.doc.child(1).attrs.level, 1)
  assert.equal(e.run('toggleSubheading'), true)
  assert.equal(e.state.doc.child(1).attrs.level, 2)
  assert.equal(e.key('J', true, true, 74), true)
  assert.ok(e.state.doc.child(1).eq(p('body')))
})

test('block alignment toggles body text and selected images and survives heading changes', () => {
  const image = schema.nodes.image.create({ src: 'https://example.com/pic.png' })
  const e = editor(p('body'), image)
  e.select('body', 2)
  assert.equal(e.key('E', true, true, 69), true)
  assert.equal(e.state.doc.child(1).attrs.align, 'center')
  assert.equal(e.run('toggleHeading'), true)
  assert.equal(e.state.doc.child(1).type, schema.nodes.heading)
  assert.equal(e.state.doc.child(1).attrs.align, 'center')
  assert.equal(e.run('toggleHeading'), true)
  assert.equal(e.state.doc.child(1).type, paragraph)
  assert.equal(e.state.doc.child(1).attrs.align, 'center')
  assert.equal(e.run('toggleBlockAlignment'), true)
  assert.equal(e.state.doc.child(1).attrs.align, 'left')

  const imagePos = e.state.doc.firstChild!.nodeSize + e.state.doc.child(1).nodeSize
  e.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, imagePos)))
  assert.equal(e.key('E', true, true, 69), true)
  assert.equal(e.state.doc.lastChild!.attrs.align, 'center')
  assert.ok(e.state.selection instanceof NodeSelection)
  assert.equal(e.run('toggleBlockAlignment'), true)
  assert.ok(e.state.doc.lastChild!.eq(image))
})

test('title formatting accepts inline code and math and strips other pasted marks', () => {
  const { code, em, strong, highlight } = schema.marks
  const e = editor(p('body'))
  e.select('', 0)
  e.paste(new Slice(Fragment.from(schema.text('title', [em.create(), strong.create(),
    highlight.create({ color: 'yellow' })])), 0, 0))
  assert.equal(e.state.doc.firstChild!.textContent, 'title')
  assert.equal(e.state.doc.firstChild!.firstChild!.marks.length, 0)
  e.select('title', 0, 5)
  for (const command of ['toggleBlockAlignment', 'toggleBold', 'toggleItalic', 'toggleHighlight',
    'highlightYellow', 'editLink', 'shiftEnter'] as const) {
    assert.equal(e.run(command), false, command)
  }
  assert.equal(e.run('toggleInlineCode'), true)
  assert.equal(e.state.doc.firstChild!.firstChild!.marks[0]!.type, code)
  assert.equal(e.run('toggleInlineMath'), true)
  assert.equal(e.state.doc.firstChild!.firstChild!.type, schema.nodes.math_inline)
  e.state.doc.check()
})

test('alignment leaves list text, code, math blocks, and tables left as authored', () => {
  const { code_block, math_block } = schema.nodes
  const e = editor(p('body'), bullet_list.create(null, item('list')), code_block.create(null, schema.text('code')),
    math_block.create(null, schema.text('math')))
  for (const text of ['list', 'code', 'math']) {
    e.select(text)
    assert.equal(e.run('toggleBlockAlignment'), false)
  }
  e.select('body')
  assert.equal(e.run('insertTable'), true)
  assert.equal(e.run('toggleBlockAlignment'), false)
})

test('table punctuation shortcuts pass through outside tables while undo stays reserved', () => {
  const e = editor(p('body'))
  e.select('body', 1)
  const before = e.state
  for (const key of ['[', ']', ',', '.']) assert.equal(e.key(key, true), false)
  assert.equal(e.key('<', true, true, 188), false)
  assert.equal(e.key('>', true, true, 190), false)
  assert.equal(e.key('z', true), true)
  assert.equal(e.key('Z', true, true, 90), true)
  assert.equal(e.state, before)
  assert.equal(e.can('outdentList'), false)
  assert.equal(e.key('f', true), false)
  assert.equal(e.key('x'), false)
  assert.equal(e.run('undoInputRule'), false)

  assert.equal(e.run('insertTable'), true)
  const inTable = e.state
  assert.equal(e.can('insertTable'), false)
  assert.equal(e.key('T', true, true, 84), true)
  assert.equal(e.state, inTable)

  e.select('body', 1, 1)
  assert.equal(e.run('toggleCodeBlock'), true)
  const inCode = e.state
  assert.equal(e.can('toggleHighlight'), false)
  assert.equal(e.key('y', true), true)
  assert.equal(e.state, inCode)
})

test('Enter and Shift-Enter are consumed even when neither can edit the selection', () => {
  const e = editor(p('body'))
  e.dispatch(e.state.tr.setSelection(new AllSelection(e.state.doc)))
  const before = e.state
  assert.equal(e.run('enter'), false)
  assert.equal(e.run('shiftEnter'), false)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.key('Enter', false, true), true)
  assert.equal(e.state, before)
})

test('typing list prefixes converts body paragraphs and Backspace restores the prefix', () => {
  for (const [prefix, type] of [['-', bullet_list], ['1.', ordered_list]] as const) {
    const e = editor(p(prefix))
    e.select(prefix, prefix.length)
    e.type(' ')
    assert.equal(e.state.doc.child(1).type.name, type.name)
    assert.equal(e.state.doc.child(1).textContent, '')
    assert.equal(e.key('Backspace'), true)
    assert.equal(e.state.doc.child(1).type.name, paragraph.name)
    assert.equal(e.state.doc.child(1).textContent, `${prefix} `)
  }
})

test('a consecutive numbered prefix joins the preceding list and Backspace restores it', () => {
  const e = editor(ordered_list.create({ order: 4 }, item('one')), p('5.following'))
  e.select('5.following', 2)
  e.type(' ')
  assert.equal(e.state.doc.childCount, 2)
  assert.equal(e.state.doc.child(1).lastChild!.textContent, 'following')
  assert.equal(e.state.selection.$from.parentOffset, 0)
  assert.equal(e.key('Backspace'), true)
  assert.equal(e.state.doc.lastChild!.textContent, '5. following')
})

test('title cannot become a list through typing or shortcuts', () => {
  const e = editor()
  e.select('')
  e.type('-')
  e.type(' ')
  e.key('i', true, true)
  assert.equal(e.state.doc.firstChild?.type.name, title.name)
  assert.equal(e.state.doc.firstChild?.textContent, '- ')
})

test('shortcuts wrap multiple paragraphs, switch list type, and toggle off', () => {
  const e = editor(p('one'), p('two'))
  e.select('one', 0, 8)
  assert.equal(e.key('o', true, true), true)
  assert.equal(e.state.doc.child(1).type.name, ordered_list.name)
  assert.equal(e.state.doc.child(1).childCount, 2)
  assert.equal(e.key('i', true, true), true)
  assert.equal(e.state.doc.child(1).type.name, bullet_list.name)
  assert.equal(e.key('i', true, true), true)
  assert.equal(e.state.doc.child(1).type.name, paragraph.name)
  assert.equal(e.state.doc.child(2).textContent, 'two')
})

test('list toggles affect selected items and preserve a backward text selection', () => {
  const e = editor(ordered_list.create({ order: 3 }, [item('one'), item('two', 1), item('three')]))
  e.select('two', 3, -3)
  assert.ok(e.run('toggleBulletList'))
  assert.deepEqual(e.state.doc.content.content.map(node => node.type.name),
    ['title', 'ordered_list', 'bullet_list', 'ordered_list'])
  assert.deepEqual([e.state.doc.child(1).attrs.order, e.state.doc.child(3).attrs.order], [3, 4])
  assert.equal(e.state.doc.child(2).firstChild!.attrs.indent, 1)
  assert.equal(e.state.selection.anchor - e.state.selection.head, 3)
  assert.ok(e.run('toggleBulletList'))
  assert.equal(e.state.selection.$from.parent.type, paragraph)
  assert.equal(e.state.selection.anchor - e.state.selection.head, 3)
  assert.equal(e.state.selection.$from.parent.textContent, 'two')
  e.state.doc.check()
})

// Follow the same implicit increment as an <ol>, with explicit value overrides.
function displayedNumbers(state: EditorState) {
  const list = state.doc.child(1)
  const start = state.doc.firstChild!.nodeSize + 1
  const overrides = orderedNumbering.getState(state)!
  let next = list.attrs.order
  const numbers: number[] = []
  list.forEach((_item, offset) => {
    const pos = start + offset
    const value = overrides.find(pos, pos).find(decoration => decoration.from === pos)?.type.attrs.value
    if (value !== undefined) next = Number(value)
    numbers.push(next++)
  })
  return numbers
}

test('ordered indentation starts a sequence that accepts its own typed starting number', () => {
  const e = editor(p('7.'))
  e.select('7.', 2)
  e.type(' ')
  e.type('Plan the trip')
  assert.ok(e.key('Enter'))
  assert.deepEqual(displayedNumbers(e.state), [7, 8])
  assert.ok(e.key('Tab'))
  assert.deepEqual(displayedNumbers(e.state), [7, 1])

  e.type('3.')
  e.type(' ')
  assert.equal(e.state.selection.$from.parent.textContent, '')
  assert.deepEqual(displayedNumbers(e.state), [7, 3])
  assert.ok(e.key('Backspace'))
  assert.equal(e.state.selection.$from.parent.textContent, '3. ')
  assert.deepEqual(displayedNumbers(e.state), [7, 1])
  e.select('3. ', 2, 1)
  e.type(' ')
  assert.deepEqual(displayedNumbers(e.state), [7, 3])
  e.type('Book flights')
  assert.ok(e.key('Enter'))
  assert.equal(e.state.selection.$from.parent.attrs.orderStart, null)
  e.type('4.')
  e.type(' ')
  assert.equal(e.state.selection.$from.parent.textContent, '4. ')
  e.type('Reserve a hotel')
  assert.ok(e.key('Enter'))
  assert.ok(e.key('Tab', false, true))
  assert.deepEqual(displayedNumbers(e.state), [7, 3, 4, 8])
  e.type('Pack')
  assert.ok(e.key('Enter'))
  assert.ok(e.key('Tab'))
  assert.deepEqual(displayedNumbers(e.state), [7, 3, 4, 8, 1])

  const restored = EditorState.create({ doc: schema.nodeFromJSON(e.state.doc.toJSON()), plugins: editorPlugins() })
  assert.deepEqual(displayedNumbers(restored), [7, 3, 4, 8, 1])
  restored.doc.check()
})

test('bulleted and numbered lists move children with their parent and prevent indent jumps', () => {
  for (const type of [bullet_list, ordered_list]) {
    const child = list_item.create({ indent: 1, orderStart: type === ordered_list ? 3 : null }, schema.text('child'))
    const e = editor(type.create(null, [item('first'), item('parent'), child, item('last')]))
    e.select('first')
    assert.ok(e.key('Tab'))
    assert.equal(e.state.selection.$from.parent.attrs.indent, 0)
    e.select('parent', 1, 2)
    assert.ok(e.key('Tab'))
    assert.ok(e.key('Tab'))
    const indents = () => e.state.doc.child(1).content.content.map(item => item.attrs.indent)
    assert.deepEqual(indents(), [0, 1, 2, 0])
    if (type === ordered_list) assert.deepEqual(displayedNumbers(e.state), [1, 1, 3, 2])
    assert.equal(e.state.doc.child(1).textContent, 'firstparentchildlast')
    assert.ok(e.key('Tab', false, true))
    assert.deepEqual(indents(), [0, 0, 1, 0])
    if (type === ordered_list) assert.deepEqual(displayedNumbers(e.state), [1, 2, 3, 3])
    assert.ok(e.run('undo'))
    assert.deepEqual(indents(), [0, 1, 2, 0])
  }
})

test('Tab inserts literal text and Shift-Tab keeps focus in the editor', () => {
  const e = editor(p('body'))
  e.select('body', 1, 2)
  assert.equal(e.key('Tab'), true)
  assert.equal(e.state.doc.child(1).textContent, 'b\ty')
  assert.equal(e.state.selection.$from.parentOffset, 2)
  const afterTab = e.state
  assert.equal(e.key('Tab', false, true), true)
  assert.equal(e.state, afterTab)
  assert.equal(e.noteFocused, false)
  assert.equal(e.run('undo'), true)
  assert.equal(e.state.doc.child(1).textContent, 'body')

  assert.equal(e.run('toggleCodeBlock'), true)
  e.select('body')
  assert.equal(e.key('Tab'), true)
  assert.equal(e.state.doc.child(1).textContent, '\tbody')
})

test('Escape moves focus out of the editor and preserves its selection', () => {
  const e = editor(p('body'))
  e.select('body', 1, 2)
  const before = e.state
  assert.equal(e.key('Escape'), true)
  assert.equal(e.noteFocused, true)
  assert.equal(e.state, before)
})

test('Enter preserves indentation and exits an empty middle item without renumbering the rest', () => {
  const e = editor(ordered_list.create({ order: 4 }, [item('parent'), item('one', 1), item('two')]))
  e.select('one', 3)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.state.doc.child(1).childCount, 4)
  assert.equal(e.state.selection.$from.parent.attrs.indent, 1)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.state.doc.child(2).type, paragraph)
  assert.equal(e.state.doc.child(1).attrs.order, 4)
  assert.equal(e.state.doc.child(3).attrs.order, 5)
  assert.equal(e.state.doc.child(3).textContent, 'two')
  e.state.doc.check()
})

test('Enter across list items continues at the selection start’s indentation', () => {
  const e = editor(bullet_list.create(null, [item('parent'), item('first', 1), item('last', 1)]))
  e.select('first', 2)
  const from = e.state.selection.from
  e.select('last', 4)
  e.selectPosition(from, e.state.selection.to)
  assert.ok(e.key('Enter'))
  assert.ok(e.state.doc.child(1).eq(bullet_list.create(null, [item('parent'), item('fi', 1), item('', 1)])))
  assert.equal(e.state.selection.$from.parent.attrs.indent, 1)
})

test('undo and redo preserve list creation', () => {
  const e = editor(p('one'))
  e.select('one')
  e.key('o', true, true)
  e.key('z', true)
  assert.equal(e.state.doc.child(1).type.name, paragraph.name)
  e.key('z', true, true)
  assert.equal(e.state.doc.child(1).type.name, ordered_list.name)
})


test('table creation, punctuation shortcuts, and structural changes have isolated undo steps', () => {
  const e = editor(p('body'))
  e.select('body')
  assert.equal(e.key('t', true), false)
  assert.equal(e.key('T', true, true, 84), true)
  assert.equal(tableContext(e.state)?.map.width, 2)
  assert.equal(tableContext(e.state)?.map.height, 2)
  e.key('.', true)
  assert.equal(tableContext(e.state)?.map.width, 3)
  e.key('>', true, true, 190)
  assert.equal(tableContext(e.state)?.map.height, 3)
  e.type('typed')
  e.run('undo')
  assert.equal(e.state.doc.textContent.includes('typed'), false)
  assert.equal(tableContext(e.state)?.map.height, 3)
  e.run('undo')
  assert.equal(tableContext(e.state)?.map.height, 2)
  assert.equal(tableContext(e.state)?.map.width, 3)
  e.run('undo')
  assert.equal(tableContext(e.state)?.map.width, 2)
  e.run('redo')
  assert.equal(tableContext(e.state)?.map.width, 3)
})

test('Backspace at the collapsed table edge deletes the table in one undo step', () => {
  const e = editor(p('before'), p('after'))
  e.select('before')
  e.run('insertTable')
  e.selectCell(1, 1)
  e.type('last cell')
  const before = e.state.doc
  const last = e.state.selection.head
  assert.ok(e.key('ArrowRight'))
  assert.ok(e.state.selection.empty)
  assert.equal(e.state.selection.$head.nodeBefore?.type, schema.nodes.table)
  assert.ok(e.key('ArrowLeft'))
  assert.equal(e.state.selection.head, last)
  e.key('ArrowRight')
  assert.ok(e.key('Backspace'))
  assert.deepEqual(e.state.doc.content.content.map(n => n.textContent), ['', 'before', 'after'])
  assert.ok(e.run('undo'))
  assert.ok(e.state.doc.eq(before))
})

test('Left from the following paragraph stops at the table or image edge', () => {
  const cell = schema.nodes.table_cell.create(null, schema.text('inside'))
  const table = schema.nodes.table.create(null, schema.nodes.table_row.create(null, cell))
  const image = schema.nodes.image.create({ src: 'https://example.com/image.png' })
  for (const object of [table, image]) {
    for (const text of ['', 'after']) {
      const e = editor(p('before'), object, p(text))
      const start = e.state.doc.content.size - text.length - 1
      e.selectPosition(start)
      assert.ok(e.key('ArrowLeft'))
      assert.ok(e.state.selection.empty)
      assert.equal(e.state.selection.$head.nodeBefore, object)
      assert.ok(e.key('ArrowRight'))
      assert.equal(e.state.selection.head, start)
      e.key('ArrowLeft')
      assert.ok(e.key('Backspace'))
      assert.deepEqual(e.state.doc.content.content.map(n => n.textContent), ['', 'before', text])
      assert.ok(e.run('undo'))
      assert.ok(e.state.doc.child(2).eq(object))
    }
  }
})

test('left edge supports navigation, typing and forward deletion with undo', () => {
  const cell = schema.nodes.table_cell.create(null, schema.text('first'))
  const table = schema.nodes.table.create(null, schema.nodes.table_row.create(null, cell))
  const image = schema.nodes.image.create({ src: 'https://example.com/img.png' })
  for (const object of [table, image]) {
    const e = editor(p('before'), object, p('after'))
    e.select('before', 6)
    const start = e.state.selection.head
    e.key('ArrowRight')
    const left = e.state.selection
    assert.ok(left.empty)
    assert.equal(left.$head.nodeAfter, object)
    e.key('ArrowLeft')
    assert.equal(e.state.selection.head, start)
    e.key('ArrowRight')
    e.key('ArrowRight')
    if (object === table) assert.equal(e.state.selection.$head.parent, cell)
    else assert.equal(e.state.selection.$head.nodeBefore, image)
    e.key('ArrowLeft')
    assert.ok(e.state.selection.eq(left))
    e.type('!')
    assert.equal(e.state.doc.child(1).textContent, 'before!')
    assert.equal(e.state.doc.child(2), object)
    e.key('ArrowRight')
    e.key('Delete')
    assert.deepEqual(e.state.doc.content.content.map(n => n.textContent), ['', 'before!', 'after'])
    e.run('undo')
    assert.equal(e.state.selection.toJSON().side, 'left')
    assert.ok(e.state.doc.child(2).eq(object))
  }
})

test('adjacent images each have their own edge at the shared document position', () => {
  const image = schema.nodes.image.create({ src: 'https://example.com/img.png' })
  const e = editor(p('a'), image, image, p('b'))
  e.select('a', 1)
  e.key('ArrowRight')
  e.key('ArrowRight')
  const right = e.state.selection
  e.key('ArrowRight')
  assert.equal(e.state.selection.head, right.head)
  assert.equal(e.state.selection.eq(right), false)
  e.key('ArrowLeft')
  assert.ok(e.state.selection.eq(right))
})

test('plain arrows reach image edges from a list and cross without selecting it', () => {
  const image = schema.nodes.image.create({ src: 'https://example.com/img.png' })
  for (const [ahead, back] of [['ArrowRight', 'ArrowLeft'], ['ArrowDown', 'ArrowUp']]) {
    const e = editor(bullet_list.create(null, item('before')), image, p('after'))
    e.select('before', 6)
    for (const [key, side] of [[ahead, 'left'], [ahead, 'right'], [back, 'left']]) {
      assert.ok(e.key(key))
      assert.ok(e.state.selection.empty)
      assert.equal(e.state.selection.toJSON().side, side)
    }
    assert.ok(e.key(back))
    assert.equal(e.state.selection.head, e.state.selection.$head.end())
    assert.equal(e.state.selection.$head.parent.textContent, 'before')
  }
})

test('typing at the edge keeps the object and inserts text after it', () => {
  const image = schema.nodes.image.create({ src: 'https://example.com/image.png' })
  const e = editor(image, p('tail'))
  e.select('tail')
  e.key('ArrowLeft')
  e.type('new ')
  assert.ok(e.state.doc.child(1).eq(image))
  assert.equal(e.state.doc.lastChild?.textContent, 'new tail')
})

test('table Enter preserves the column and final-row Enter grows the table', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  e.selectCell(0, 1)
  e.key('Enter')
  assert.equal(tableContext(e.state)?.row, 1)
  assert.equal(tableContext(e.state)?.column, 1)
  e.key('Enter')
  assert.equal(tableContext(e.state)?.map.height, 3)
  assert.equal(tableContext(e.state)?.row, 2)
  assert.equal(tableContext(e.state)?.column, 1)
  e.run('undo')
  assert.equal(tableContext(e.state)?.map.height, 2)
})

test('table Tab navigates cells and adds a row only after the final cell', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  e.key('Tab', false, true)
  assert.equal(tableContext(e.state)?.column, 0)
  e.key('Tab')
  assert.equal(tableContext(e.state)?.column, 1)
  e.key('Tab')
  assert.equal(tableContext(e.state)?.row, 1)
  assert.equal(tableContext(e.state)?.column, 0)
  e.key('Tab', false, true)
  assert.equal(tableContext(e.state)?.row, 0)
  assert.equal(tableContext(e.state)?.column, 1)
  e.selectCell(1, 1)
  e.key('Tab')
  assert.equal(tableContext(e.state)?.map.height, 3)
  assert.equal(tableContext(e.state)?.row, 2)
  assert.equal(tableContext(e.state)?.column, 0)
})

test('table cells permit inline formatting and breaks, and reject block commands', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  e.type('hello')
  e.key('Enter', false, true)
  e.type('world')
  const cell = e.state.selection.$from.parent
  assert.equal(cell.type.name, 'table_cell')
  assert.equal(cell.child(1).type.name, 'hard_break')
  assert.equal(e.run('toggleHeading'), false)
  assert.equal(e.run('toggleSubheading'), false)
  assert.equal(e.run('toggleBulletList'), false)
  assert.equal(e.run('toggleOrderedList'), false)
  assert.equal(e.run('toggleCodeBlock'), false)
  assert.equal(e.run('toggleBlockMath'), false)
  assert.equal(e.run('insertTable'), false)
  for (const name of ['heading', 'bullet_list', 'code_block', 'math_block', 'table']) {
    const node = schema.nodes[name].createAndFill()!
    assert.equal(cell.type.validContent(Fragment.from(node)), false)
  }
  e.state.doc.check()
})

test('table exit reuses a following paragraph and creates one when needed', () => {
  for (const following of [false, true]) {
    const e = editor(p('body'), ...(following ? [p('after')] : []))
    e.select('body')
    e.run('insertTable')
    const count = e.state.doc.childCount
    e.key('Enter', true)
    assert.equal(e.state.selection.$from.parent.type.name, 'paragraph')
    assert.equal(e.state.selection.$from.parent.textContent, following ? 'after' : '')
    assert.equal(e.state.doc.childCount, count + (following ? 0 : 1))
  }
})

test('the final row and column are protected independently, without adding undo steps', () => {
  const e = editor(p('before'), p('after'))
  e.select('before')
  e.run('insertTable')
  e.key(',', true)
  assert.equal(e.can('deleteTableColumn'), false)
  assert.equal(e.can('deleteTableRow'), true)
  const oneColumn = e.state
  assert.ok(e.key(',', true))
  assert.equal(e.state, oneColumn)
  e.key('<', true, true, 188)
  const oneCell = e.state
  for (const command of ['deleteTableRow', 'deleteTableColumn'] as const) {
    assert.equal(e.can(command), false)
    assert.equal(e.run(command), false)
  }
  assert.ok(e.key('<', true, true, 188))
  assert.equal(e.state, oneCell)
  e.run('undo')
  assert.equal(tableContext(e.state)?.map.height, 2)
  e.run('undo')
  assert.equal(tableContext(e.state)?.map.width, 2)
})

test('table controls mutate only the current column when several cells are selected', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  const { start, map } = tableContext(e.state)!
  e.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc, start + map.map[0], start + map.map[1])))
  assert.equal(e.can('deleteTableColumn'), true)
  assert.equal(e.run('deleteTableColumn'), true)
  assert.equal(tableContext(e.state)?.map.width, 1)
  e.run('undo')
  assert.equal(e.state.doc.lastChild?.type.name, 'table')
  assert.equal(TableMap.get(e.state.doc.lastChild!).width, 2)
})

test('code block newlines inherit indentation, Shift-Enter is plain, and exit reuses a paragraph', () => {
  const e = editor(p('  value'), p('after'))
  e.select('  value', 7)
  assert.equal(e.key(';', true, true), true)
  assert.equal(e.state.selection.$from.parent.type.name, 'code_block')
  e.key('Enter')
  assert.equal(e.state.selection.$from.parent.textContent, '  value\n  ')
  e.key('Enter', false, true)
  assert.equal(e.state.selection.$from.parent.textContent, '  value\n  \n')
  e.key('Enter', true)
  assert.equal(e.state.selection.$from.parent.textContent, 'after')
  assert.equal(e.state.doc.childCount, 3)
})

test('inline math toggles back to editable text and preserves the selection', () => {
  const e = editor(p('before x^2 after'))
  e.select('before x^2 after', 7, 3)
  const { anchor, head } = e.state.selection
  e.key('/', true)
  assert.equal(e.state.selection.$from.nodeAfter?.type, schema.nodes.math_inline)
  assert.equal(e.state.selection.$from.parent.type, schema.nodes.paragraph)
  e.key('/', true)
  assert.ok(e.state.doc.child(1).eq(p('before x^2 after')))
  assert.equal(e.state.selection.anchor, anchor)
  assert.equal(e.state.selection.head, head)

  e.selectPosition(anchor)
  e.key('/', true)
  e.key('/', true)
  assert.ok(e.state.doc.child(1).eq(p('before x^2 after')))
  assert.equal(e.state.selection.head, anchor)
})

test('formatting toggles a selected formula and leaves adjacent tags plain', () => {
  const strong = schema.marks.strong.create()
  const formula = schema.nodes.math_inline.create(null, schema.text('x+2'))
  const tag = schema.nodes.tag.create({ label: '#topic' })
  const e = editor(paragraph.create(null, [formula, tag]))
  const start = e.state.doc.firstChild!.nodeSize + 1
  e.selectPosition(start, start + formula.nodeSize + tag.nodeSize)
  for (const enabled of [true, false]) {
    assert.equal(e.run('toggleBold'), true)
    const block = e.state.doc.child(1)
    assert.equal(Boolean(strong.isInSet(block.child(0).marks)), enabled)
    assert.equal(block.child(0).firstChild!.marks.length, 0)
    assert.ok(block.child(1).eq(tag))
  }
})

test('the math shortcut finishes source editing and continues in the same paragraph', () => {
  const e = editor(p('tail'))
  e.select('tail')
  e.key('/', true)
  e.type('x/2')
  e.key('/', true)
  assert.equal(e.state.selection.$from.nodeBefore?.type, schema.nodes.math_inline)
  e.type(' next ')
  const block = e.state.doc.child(1)
  assert.equal(block.firstChild?.textContent, 'x/2')
  assert.equal(block.lastChild?.text, ' next tail')
})

test('arrow keys enter inline math from either side for partial source edits', () => {
  const formula = schema.nodes.math_inline.create(null, schema.text('x+2'))
  const block = paragraph.create(null, [schema.text('a'), formula, schema.text('b')])
  for (const right of [true, false]) {
    const e = editor(block)
    const start = e.state.doc.firstChild!.nodeSize + 2
    e.selectPosition(right ? start : start + formula.nodeSize)
    assert.equal(e.key(right ? 'ArrowRight' : 'ArrowLeft'), true)
    assert.equal(e.state.selection.$head.parent, formula)
    assert.equal(e.state.selection.$head.parentOffset, right ? 0 : 3)
    assert.equal(e.key(right ? 'ArrowLeft' : 'ArrowRight'), true)
    assert.equal(e.state.selection.head, right ? start : start + formula.nodeSize)
    e.selectPosition(start + 3, start + 4)
    e.type('3')
    assert.equal(e.state.doc.child(1).child(1).textContent, 'x+3')
  }
})

test('Shift-Right extends selection across an entire inline formula', () => {
  const formula = schema.nodes.math_inline.create(null, schema.text('x+2'))
  const e = editor(paragraph.create(null, [schema.text('a'), formula, schema.text('b')]))
  const start = e.state.doc.firstChild!.nodeSize + 2
  const end = start + formula.nodeSize
  for (const anchor of [start, start - 1, end]) {
    e.selectPosition(anchor, start)
    assert.equal(e.key('ArrowRight', false, true), true)
    assert.equal(e.state.selection.anchor, anchor)
    assert.equal(e.state.selection.head, end)
    assert.equal(e.key('ArrowRight', false, true), false)
  }
})

test('all four arrows cross block formula boundaries at the corresponding source edge', () => {
  const formula = schema.nodes.math_block.create(null, schema.text('x+2'))
  const before = p('before')
  const after = p('after')
  for (const [forward, backward] of [['ArrowRight', 'ArrowLeft'], ['ArrowDown', 'ArrowUp']]) {
    const e = editor(before, formula, after)
    e.select('before', before.content.size)
    assert.ok(e.key(forward))
    assert.equal(e.state.selection.$head.parent, formula)
    assert.equal(e.state.selection.$head.parentOffset, 0)
    assert.ok(e.key(backward))
    assert.equal(e.state.selection.$head.parent, before)
    assert.equal(e.state.selection.$head.parentOffset, before.content.size)

    e.select('after')
    assert.ok(e.key(backward))
    assert.equal(e.state.selection.$head.parent, formula)
    assert.equal(e.state.selection.$head.parentOffset, formula.content.size)
    assert.ok(e.key(forward))
    assert.equal(e.state.selection.$head.parent, after)
    assert.equal(e.state.selection.$head.parentOffset, 0)
  }
})

test('vertical navigation crosses formula boundaries only at the first or last visual line', () => {
  const formula = schema.nodes.math_block.create()
  const e = editor(p('before'), formula)
  e.select('before', 2)
  assert.equal(e.key('ArrowRight'), false)
  e.setVisualEdge(false)
  assert.equal(e.key('ArrowDown'), false)
  assert.equal(e.state.selection.$head.parent.textContent, 'before')
  e.setVisualEdge(true)
  assert.ok(e.key('ArrowDown'))
  assert.equal(e.state.selection.$head.parent, formula)
  assert.equal(e.state.selection.$head.parentOffset, 0)
  e.type('x')
  assert.equal(e.state.doc.lastChild!.textContent, 'x')

  const multiline = schema.nodes.math_block.create(null, schema.text('x\ny'))
  const source = editor(p('before'), multiline, p('after'))
  source.select('x\ny', 1)
  source.setVisualEdge(false)
  assert.equal(source.key('ArrowDown'), false)
  assert.equal(source.state.selection.$head.parent, multiline)
})

test('Enter in a formula or on a selected formula splits after the complete formula', () => {
  const formula = schema.nodes.math_inline.create(null, schema.text('sqrt(x)/2'))
  const left = paragraph.create(null, [schema.text('before '), formula])
  const whole = paragraph.create(null, left.content.append(Fragment.from(schema.text(' after'))))
  for (const selected of [false, true]) {
    const e = editor(whole)
    const start = e.state.doc.firstChild!.nodeSize + 1 + 'before '.length
    if (selected) e.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, start)))
    else e.selectPosition(start + 2, start + 4)
    const before = e.state
    assert.equal(e.key('Enter'), true)
    assert.ok(e.state.doc.child(1).eq(left))
    assert.ok(e.state.doc.child(2).eq(p(' after')))
    assert.equal(e.state.selection.$from.parent, e.state.doc.child(2))
    assert.equal(e.state.selection.$from.parentOffset, 0)
    assert.equal(e.run('undo'), true)
    assert.ok(e.state.doc.eq(before.doc))
    assert.ok(e.state.selection.eq(before.selection))
  }
})

test('Enter on a list formula continues the list and moves trailing text', () => {
  const e = editor(bullet_list.create(null, item('x tail')))
  e.select('x tail', 0, 1)
  e.run('toggleInlineMath')
  const formula = e.state.doc.child(1).firstChild!.firstChild!
  assert.equal(e.key('Enter'), true)
  const list = e.state.doc.child(1)
  assert.equal(list.childCount, 2)
  assert.ok(list.firstChild!.firstChild!.eq(formula))
  assert.ok(list.lastChild!.eq(item(' tail')))
  assert.equal(e.state.selection.$from.parent, list.lastChild)
})

test('Enter within a cell formula grows the final row in the same column', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  e.selectCell(1, 1)
  e.run('toggleInlineMath')
  e.type('x^2')
  const before = e.state
  assert.equal(e.key('Enter'), true)
  const context = tableContext(e.state)!
  assert.equal(context.row, 2)
  assert.equal(context.column, 1)
  assert.ok(context.table.child(1).eq(tableContext(before)!.table.child(1)))
  assert.equal(e.run('undo'), true)
  assert.ok(e.state.doc.eq(before.doc))
  assert.ok(e.state.selection.eq(before.selection))
})

test('command-Enter from inline math exits the list before the next heading', () => {
  const list = bullet_list.create(null, [item('one'), item('indented', 1)])
  const e = editor(list, schema.nodes.heading.create(null, schema.text('next')))
  e.select('indented', 2)
  e.run('toggleInlineMath')
  const before = e.state
  assert.equal(e.key('Enter', true), true)
  assert.ok(e.state.doc.child(1).eq(before.doc.child(1)))
  assert.ok(e.state.doc.child(2).eq(p()))
  assert.equal(e.state.selection.$from.parent, e.state.doc.child(2))
  assert.ok(e.state.doc.child(3).eq(before.doc.child(2)))
})

test('command-Enter reuses the paragraph after a title or paragraph', () => {
  const e = editor(p('body'), p('after'))
  const before = e.state.doc
  for (const [source, target] of [['', 'body'], ['body', 'after']]) {
    e.select(source)
    assert.equal(e.key('Enter', true), true)
    assert.equal(e.state.doc, before)
    assert.equal(e.state.selection.$from.parent.textContent, target)
    assert.equal(e.state.selection.$from.parentOffset, 0)
  }
})

test('block math accepts multiline source and command-Enter commits into following text', () => {
  const e = editor(p('x^2'), p('after'))
  e.select('x^2', 3)
  assert.equal(e.key('/', true, true), true)
  e.key('Enter')
  e.type('+y^2')
  assert.equal(e.state.selection.$from.parent.textContent, 'x^2\n+y^2')
  e.key('Enter', true)
  assert.equal(e.state.selection.$from.parent.textContent, 'after')
})

test('Shift-Enter adds an inline break and command-Enter leaves the list', () => {
  const e = editor(bullet_list.create(null, [item('one')]), p('after'))
  e.select('one', 3)
  e.key('Enter', false, true)
  assert.equal(e.state.selection.$from.parent.lastChild?.type.name, 'hard_break')
  e.type('two')
  assert.equal(e.state.doc.child(1).childCount, 1)
  e.key('Enter', true)
  assert.equal(e.state.selection.$from.parent.textContent, 'after')
})

test('highlight remembers a color per editor and initially uses yellow', () => {
  const e = editor(p('one two'))
  e.select('one two', 0, 3)
  e.key('y', true)
  assert.equal(e.state.doc.child(1).firstChild?.marks[0].attrs.color, 'yellow')
  e.run('highlightPink')
  assert.equal(highlightKey.getState(e.state), 'pink')
  e.run('toggleHighlight')
  assert.equal(e.state.doc.child(1).firstChild?.marks.length, 0)
  e.select('one two', 4, 3)
  e.run('toggleHighlight')
  assert.equal(e.state.doc.child(1).lastChild?.marks[0].attrs.color, 'pink')
  assert.equal(highlightKey.getState(editor(p()).state), 'yellow')
})

test('empty inline math accepts browser text input', () => {
  const e = editor(p())
  e.selectPosition(3)
  e.run('toggleInlineMath')
  assert.equal(e.beforeInput('x^2'), true)
  assert.equal(e.state.selection.$from.parent.textContent, 'x^2')
  e.run('commitMath')
  assert.equal(e.beforeInput('body text'), false)
})

test('mixed block paste keeps the group together after the enclosing table', () => {
  const e = editor(p('body'))
  e.select('body')
  e.run('insertTable')
  const fragment = Fragment.from([
    p('first'),
    schema.nodes.bullet_list.create(null, [item('second'), item('third')]),
    schema.nodes.code_block.create(null, schema.text('fourth\nfifth')),
  ])
  e.paste(new Slice(fragment, 1, 1))
  const blocks = e.state.doc.content.content
  const table = blocks.findIndex(node => node.type === schema.nodes.table)
  assert.equal(blocks[table].textContent, '')
  assert.ok(Fragment.from(blocks.slice(table + 1, table + 4)).eq(fragment))
  e.state.doc.check()
  e.run('undo')
  assert.equal(tableContext(e.state)?.table.textContent, '')
})

test('paragraphs paste as lines in a cell and a copied grid fills selected cells', () => {
  const { table, table_row, table_cell } = schema.nodes
  const grid = (a: string, b: string) => table.create(null, table_row.create(null,
    [a, b].map(text => table_cell.create(null, schema.text(text)))))
  const e = editor(grid('left', 'right'))
  e.select('left', 4)
  e.paste(new Slice(Fragment.from([p(' one'), p('two')]), 1, 1))
  assert.equal(e.state.selection.$from.parent.textBetween(0, e.state.selection.$from.parent.content.size, '', '\n'), 'left one\ntwo')
  const context = tableContext(e.state)!
  e.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc,
    context.start + context.map.map[0], context.start + context.map.map[1])))
  e.paste(new Slice(Fragment.from(grid('A', 'B')), 0, 0))
  assert.ok(e.state.doc.child(1).eq(grid('A', 'B')))
  assert.equal(e.state.doc.childCount, 2)
})

test('multiblock paste stays within one list item', () => {
  const e = editor(bullet_list.create(null, [item('before', 2), item('next')]))
  e.select('before', 6)
  e.paste(new Slice(Fragment.from([p(' first'), p('second')]), 0, 0))
  const list = e.state.doc.child(1)
  assert.equal(e.state.doc.childCount, 2)
  assert.equal(list.childCount, 2)
  assert.equal(list.firstChild!.attrs.indent, 2)
  assert.equal(list.firstChild!.textBetween(0, list.firstChild!.content.size, '', '\n'), 'before first\nsecond')
  assert.equal(list.lastChild!.textContent, 'next')
  e.state.doc.check()
})

test('deleting a row or column keeps the caret in the nearest surviving cell', () => {
  const { table, table_row, table_cell } = schema.nodes
  const grid = table.create(null, [0, 1, 2].map(r => table_row.create(null,
    [0, 1, 2].map(c => table_cell.create(null, schema.text(`${r},${c}`))))))
  for (const axis of ['row', 'column']) {
    for (const index of [0, 1, 2]) {
      const e = editor(grid, p('after'))
      const row = axis === 'row' ? index : 2
      const col = axis === 'column' ? index : 2
      e.select(`${row},${col}`)
      const before = e.state.doc
      assert.ok(e.run(axis === 'row' ? 'deleteTableRow' : 'deleteTableColumn'))
      const neighbor = index === 2 ? 1 : index + 1
      const label = axis === 'row' ? `${neighbor},${col}` : `${row},${neighbor}`
      assert.equal(e.state.selection.$head.parent.type, table_cell)
      assert.equal(e.state.selection.$head.parent.textContent, label)
      e.type('x')
      assert.equal(e.state.selection.$head.parent.textContent, 'x' + label)
      e.run('undo')
      e.run('undo')
      assert.ok(e.state.doc.eq(before))
    }
  }
})

test('table commands preserve cells that span across a deleted row', () => {
  const { table, table_row, table_cell } = schema.nodes
  const cell = (text: string, attrs = {}) => table_cell.create(attrs, schema.text(text))
  const grid = table.create(null, [
    table_row.create(null, [cell('A', { colspan: 2, rowspan: 2 }), cell('B', { rowspan: 2 })]),
    table_row.create(),
    table_row.create(null, [cell('C'), cell('D'), cell('E')]),
  ])
  const e = editor(grid)
  e.select('A')
  assert.equal(e.key('Tab'), true)
  assert.equal(e.state.selection.$head.parent.textContent, 'B')
  assert.equal(e.key('Tab', false, true), true)
  assert.equal(e.state.selection.$head.parent.textContent, 'A')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.state.selection.$head.parent.textContent, 'C')
  e.select('A')
  assert.ok(e.run('deleteTableRow'))
  const current = tableContext(e.state)!
  assert.equal(current.map.problems, null)
  assert.deepEqual([current.map.width, current.map.height], [3, 2])
  assert.deepEqual(current.table.firstChild!.content.content.map(node => node.textContent), ['A', 'B'])
  assert.equal(e.state.selection.$head.parent.textContent, 'A')
  assert.ok(e.run('undo'))
  assert.ok(e.state.doc.child(1).eq(grid))

  assert.ok(e.run('deleteTableColumn'))
  const narrowed = tableContext(e.state)!
  assert.equal(narrowed.map.problems, null)
  assert.deepEqual([narrowed.map.width, narrowed.map.height], [2, 3])
  assert.equal(narrowed.table.firstChild!.firstChild!.attrs.colspan, 1)
  assert.equal(narrowed.table.firstChild!.lastChild!.textContent, 'B')
})

test('inserting a row through merged cells preserves the original column positions', () => {
  const { table, table_row, table_cell } = schema.nodes
  const cell = (text: string, attrs = {}) => table_cell.create(attrs, schema.text(text))
  const grid = table.create(null, [
    table_row.create(null, [cell('A', { colspan: 2, rowspan: 2 }), cell('B', { rowspan: 2 }), cell('C')]),
    table_row.create(null, cell('D')),
  ])
  const e = editor(grid)
  e.select('C')
  assert.ok(e.run('insertTableRow'))
  const current = tableContext(e.state)!
  assert.equal(current.map.problems, null)
  assert.deepEqual([current.map.width, current.map.height], [4, 3])
  e.selectCell(2, 2)
  assert.equal(e.state.selection.$head.parent.textContent, 'B')
  e.selectCell(2, 3)
  assert.equal(e.state.selection.$head.parent.textContent, 'D')
})

test('mixed inline formats apply first and clear on a second toggle', () => {
  for (const [command, type] of [
    ['toggleBold', schema.marks.strong], ['toggleItalic', schema.marks.em],
    ['toggleInlineCode', schema.marks.code], ['toggleHighlight', schema.marks.highlight],
  ] as const) {
    const e = editor(paragraph.create(null, [schema.text('a', [type.create()]), schema.text('b')]))
    e.select('ab', 2, -2)
    const before = e.state
    assert.equal(e.run(command), true)
    assert.equal(e.state.doc.child(1).childCount, 1)
    assert.ok(type.isInSet(e.state.doc.child(1).firstChild!.marks))
    assert.ok(e.state.selection.eq(before.selection))
    assert.equal(e.run(command), true)
    assert.ok(e.state.doc.child(1).eq(p('ab')))
  }

  const code = schema.text('c', [schema.marks.code.create()])
  const e = editor(paragraph.create(null, [schema.text('a', [schema.marks.strong.create()]), schema.text('b'), code]))
  e.select('abc', 0, 3)
  e.run('toggleBold')
  e.run('toggleBold')
  assert.ok(e.state.doc.child(1).eq(paragraph.create(null, [schema.text('ab'), code])))
})

test('alignment toggles eligible blocks together and preserves selection and skipped blocks', () => {
  const list = bullet_list.create(null, item('nested'))
  const heading = schema.nodes.heading.create({ level: 2, align: 'center' }, schema.text('h'))
  const e = editor(heading, list, p('last'))
  e.dispatch(e.state.tr.setSelection(new AllSelection(e.state.doc)))
  const before = e.state
  e.run('toggleBlockAlignment')
  assert.equal(e.state.doc.child(1).attrs.align, 'center')
  assert.equal(e.state.doc.child(3).attrs.align, 'center')
  assert.ok(e.state.doc.child(2).eq(list))
  assert.ok(e.state.selection.eq(before.selection))
  e.run('undo')
  assert.ok(e.state.doc.eq(before.doc))
  e.run('toggleBlockAlignment')
  e.run('toggleBlockAlignment')
  assert.equal(e.state.doc.child(1).attrs.align, 'left')
  assert.equal(e.state.doc.child(3).attrs.align, 'left')
})

test('Shift-Enter preserves an edited or selected inline formula and undo restores the selection', () => {
  const formula = schema.nodes.math_inline.create(null, schema.text('x+y'))
  for (const selected of [false, true]) {
    const e = editor(paragraph.create(null, [formula, schema.text('tail')]))
    const start = e.state.doc.firstChild!.nodeSize + 1
    if (selected) e.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, start)))
    else e.selectPosition(start + 2)
    const before = e.state
    assert.equal(e.key('Enter', false, true), true)
    assert.ok(e.state.doc.child(1).eq(paragraph.create(null, [formula, schema.nodes.hard_break.create(), schema.text('tail')])))
    assert.equal(e.state.selection.$from.nodeAfter?.text, 'tail')
    e.run('undo')
    assert.ok(e.state.doc.eq(before.doc))
    assert.ok(e.state.selection.eq(before.selection))
    assert.equal(e.run('continueAfterBlock'), true)
    assert.equal(e.state.selection.$from.parent, e.state.doc.child(2))
  }
})
