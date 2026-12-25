import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import type { Selection } from 'prosemirror-state'
import { CellSelection } from 'prosemirror-tables'
import { Fragment, Slice } from 'prosemirror-model'
import { schema } from '../src/schema.ts'
import { undoInputRule } from 'prosemirror-inputrules'
import { EdgeCaret } from '../src/block-edge.ts'
import { editorPlugins } from '../src/editor.ts'
import { insertImage, openLink, setLink, removeLink, mediaPlugin, readingFiles } from '../src/media.ts'
import { linkURL, imageURL } from '../src/urls.ts'

function editor(text = '', type = 'paragraph') {
  let state = EditorState.create({ schema, plugins: editorPlugins(), doc: schema.nodes.doc.create(null, [
    schema.nodes.title.create(), schema.nodes[type].create(null, text ? schema.text(text) : null),
  ]) })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3, 3 + text.length)))
  return {
    get state() { return state },
    run(command: ReturnType<typeof setLink>) { return command(state, tr => { state = state.apply(tr) }) },
    select(from: number, to = from) { state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to))) },
  }
}

test('a link is a single leaf whose name and destination can be edited independently', () => {
  const e = editor('read more')
  e.run((state, dispatch) => {
    dispatch?.(state.tr.addMark(3, 12, schema.marks.strong.create()))
    return true
  })
  assert.equal(e.run(setLink('https://example.com')), true)
  const link = () => e.state.doc.lastChild!.firstChild!
  assert.equal(link().type, schema.nodes.link)
  assert.equal(link().nodeSize, 1)
  assert.equal(link().attrs.label, 'read more')
  assert.equal(link().attrs.href, 'https://example.com/')
  assert.ok(schema.marks.strong.isInSet(link().marks))
  e.select(3, 4)
  assert.equal(e.run(setLink('https://example.org')), true)
  assert.equal(link().attrs.label, 'read more')
  assert.equal(link().attrs.href, 'https://example.org/')
  assert.equal(e.run(setLink('https://example.org', 'Example')), true)
  assert.equal(link().attrs.label, 'Example')
  assert.equal(e.run(removeLink), true)
  assert.equal(link().text, 'Example')
  assert.ok(schema.marks.strong.isInSet(link().marks))
})

test('the link command detects an address under the cursor before it is marked', () => {
  const e = editor('See HTTPS://example.com/path(foo).')
  e.select(14)
  assert.equal(e.run(setLink('https://example.org', 'Example')), true)
  const paragraph = e.state.doc.lastChild!
  assert.equal(paragraph.textContent, 'See Example.')
  assert.equal(paragraph.child(1).attrs.href, 'https://example.org/')
  assert.equal(paragraph.lastChild!.marks.length, 0)
})

test('empty selections insert URL text and images go after code and math blocks', () => {
  const e = editor()
  e.run(setLink('https://example.com'))
  assert.equal(e.state.doc.lastChild!.textContent, 'https://example.com/')
  for (const type of ['code_block', 'math_block']) {
    const e = editor('source', type)
    assert.equal(e.run(setLink('https://example.com')), false)
    assert.ok(e.run(insertImage('https://example.com/a.png')))
    assert.equal(e.state.doc.child(1).textContent, 'source')
    assert.equal(e.state.doc.child(2).type, schema.nodes.image)
  }
})

test('the open command follows only a link at the selection', () => {
  const opened: string[] = []
  const global = globalThis as { window?: unknown }
  const previous = global.window
  global.window = { open: (href: string) => opened.push(href) }
  try {
    const e = editor('read more')
    assert.equal(e.run(openLink), false)
    e.run(setLink('https://example.com'))
    e.select(3, 4)
    assert.equal(e.run(openLink), true)
    assert.deepEqual(opened, ['https://example.com/'])
  } finally {
    global.window = previous
  }
})

test('editing a link inside inline code preserves the code text', () => {
  const e = editor('code')
  e.run((state, dispatch) => {
    dispatch?.(state.tr.addMark(3, 7, schema.marks.code.create()))
    return true
  })
  for (const [from, to] of [[3, 7], [5, 5]] as const) {
    e.select(from, to)
    assert.equal(e.run(setLink('https://example.org', 'Example')), false)
    assert.equal(e.state.doc.lastChild!.textContent, 'code')
  }
})

test('images preserve selected text, support embedded data, and round-trip through JSON', () => {
  const e = editor('keep me')
  const src = 'data:image/png;base64,aGVsbG8='
  assert.equal(e.run(insertImage(src, 'example')), true)
  assert.equal(e.state.doc.child(1).type, schema.nodes.image)
  assert.equal(e.state.doc.child(2).textContent, 'keep me')
  const restored = schema.nodeFromJSON(e.state.doc.toJSON())
  restored.check()
  assert.equal(restored.child(1).attrs.src, src)
  assert.equal(e.state.selection.$from.parent.type, schema.nodes.paragraph)
  assert.equal(e.state.selection.$from.parent, e.state.doc.lastChild)
})

test('editing a selected image updates its source and size in place', () => {
  const image = schema.nodes.image.create({ src: 'https://example.org/a.png', alt: 'Diagram',
    title: 'Overview', align: 'center' })
  const doc = schema.nodes.doc.create(null, [schema.nodes.title.create(), image])
  let state = EditorState.create({ doc, selection: NodeSelection.create(doc, doc.firstChild!.nodeSize) })
  insertImage('https://example.org/b.png', undefined, 'small')(state, tr => { state = state.apply(tr) })
  assert.equal(state.doc.childCount, 2)
  assert.ok(state.selection instanceof NodeSelection)
  assert.deepEqual({ ...state.selection.node.attrs }, { ...image.attrs, src: 'https://example.org/b.png', previewSize: 'small' })
})

test('image paste and URL insertion preserve lists, cells, and the note title', () => {
  const n = schema.nodes
  const src = 'https://example.com/pic.png'
  const image = n.image.create({ src })
  const title = n.title.create(null, schema.text('Title'))
  const list = n.bullet_list.create(null, n.list_item.create(null, schema.text('item')))
  const table = n.table.create(null, n.table_row.create(null, n.table_cell.create(null, schema.text('cell'))))
  const tail = n.paragraph.create(null, schema.text('tail'))
  for (const block of [title, list, table]) {
    const doc = n.doc.create(null, block === title ? [title, tail] : [title, block, tail])
    const pos = block === title ? 2 : title.nodeSize + (block === list ? 3 : 4)
    const selections: Selection[] = [TextSelection.create(doc, pos, pos + 1)]
    if (block === table) selections.push(CellSelection.create(doc, title.nodeSize + 2))
    for (const selection of selections) {
      for (const useURL of [true, false]) {
        let state = EditorState.create({ doc, selection, plugins: editorPlugins() })
        const dispatch = (tr: import('prosemirror-state').Transaction) => { state = state.apply(tr) }
        if (useURL) assert.ok(insertImage(src)(state, dispatch))
        else {
          const slice = new Slice(Fragment.from(image), 0, 0)
          const view = { state, dispatch } as never
          assert.ok(state.plugins.some(plugin => plugin.props.handlePaste?.call(plugin, view, {} as never, slice)))
        }
        const index = block === title ? 0 : 1
        assert.ok(state.doc.child(index).eq(block))
        assert.ok(state.doc.child(index + 1).eq(image))
        assert.equal(state.selection.$from.parent, tail)
        state.doc.check()
      }
    }
  }
})

test('inserting a block at the start, middle, end, or in an empty paragraph', () => {
  const n = schema.nodes
  const mark = schema.marks.strong.create()
  for (const [text, offset, expected] of [
    ['abcd', 0, ['image', 'abcd']], ['abcd', 2, ['ab', 'image', 'cd']],
    ['abcd', 4, ['abcd', 'image']], ['', 0, ['image']],
  ] as const) {
    const p = n.paragraph.create({ align: 'center' }, text ? schema.text(text, [mark]) : null)
    const doc = n.doc.create(null, [n.title.create(), p])
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 3 + offset) })
    assert.ok(insertImage('https://example.org/a.png')(state, tr => {
      const body = tr.doc.content.content.slice(1)
      assert.deepEqual(body.map(node => node.type === n.image ? 'image' : node.textContent), expected)
      for (const node of body.filter(node => node.type === n.paragraph)) {
        assert.equal(node.attrs.align, 'center')
        assert.ok(mark.isInSet(node.firstChild!.marks))
      }
      if (offset === 2) assert.equal(tr.selection.$head.parent, body[2])
      tr.doc.check()
    }))
  }
})

test('unsafe URLs are rejected', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html;base64,YQ==', 'https://a.com\nattack']) {
    assert.equal(linkURL(url), null)
    assert.equal(imageURL(url), null)
    assert.equal(editor('text').run(setLink(url)), false)
  }
})

test('pasted URLs become links, trimming punctuation and preserving code', () => {
  const content = Fragment.from([
    schema.nodes.paragraph.create(null, schema.text('See https://example.com/path(foo). Or mailto:hi@example.com.')),
    schema.nodes.code_block.create(null, schema.text('https://example.com')),
  ])
  const slice = mediaPlugin.props.transformPasted!.call(mediaPlugin, new Slice(content, 0, 0), editor() as never, false)
  const p = slice.content.firstChild!
  assert.equal(p.child(1).attrs.label, 'https://example.com/path(foo)')
  assert.equal(p.child(1).type, schema.nodes.link)
  assert.equal(p.child(3).attrs.href, 'mailto:hi@example.com')
  assert.equal(p.lastChild!.text, '.')
  assert.equal(slice.content.lastChild!.firstChild!.marks.length, 0)
})

test('typed URLs link on a space, leave punctuation outside, and undo as an input rule', () => {
  let state = EditorState.create({ schema, plugins: editorPlugins(), doc: schema.nodes.doc.create(null, [
    schema.nodes.title.create(), schema.nodes.paragraph.create(null, schema.text('https://example.com.')),
  ]) })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, state.doc.content.size - 1)))
  const view = { get state() { return state }, composing: false, dispatch(tr: import('prosemirror-state').Transaction) { state = state.apply(tr) } }
  const handled = state.plugins.some(plugin => plugin.props.handleTextInput?.call(plugin, view as never,
    state.selection.from, state.selection.to, ' ', () => state.tr.insertText(' ')))
  assert.equal(handled, true)
  assert.equal(state.doc.lastChild!.firstChild!.attrs.label, 'https://example.com')
  assert.equal(state.doc.lastChild!.firstChild!.type, schema.nodes.link)
  assert.equal(state.doc.lastChild!.lastChild!.text, '. ')
  assert.equal(undoInputRule(state, view.dispatch), true)
  assert.equal(state.doc.lastChild!.firstChild!.marks.length, 0)
})

test('typing a space after an inline object preserves it beside a URL', () => {
  const n = schema.nodes
  for (const object of [
    n.tag.create({ label: '#topic' }),
    n.link.create({ href: 'https://example.org/', label: 'site' }),
    n.math_inline.create(null, schema.text('x')),
  ]) {
    const doc = n.doc.create(null, [n.title.create(), n.paragraph.create(null, [
      schema.text('https://example.com/'), object,
    ])])
    const selection = TextSelection.create(doc, doc.content.size - 1)
    const state = EditorState.create({ doc, selection, plugins: editorPlugins() })
    const view = { state, composing: false, dispatch() { assert.fail('Autolink replaced an inline object') } }
    const handled = state.plugins.some(plugin => plugin.props.handleTextInput?.call(plugin,
      view as never, selection.from, selection.to, ' ', () => state.tr.insertText(' ')))
    assert.equal(handled, false)
  }
})

test('async image paste maps text and edge carets through intervening edits', async () => {
  const previousReader = globalThis.FileReader
  let finish: (() => void) | undefined
  class Reader {
    result = 'data:image/png;base64,aGVsbG8='
    onload?: () => void
    readAsDataURL() { finish = () => this.onload?.() }
  }
  globalThis.FileReader = Reader as unknown as typeof FileReader
  try {
    let state = EditorState.create({ schema, plugins: editorPlugins(), doc: schema.nodes.doc.create(null, [
      schema.nodes.title.create(), schema.nodes.paragraph.create(null, schema.text('before after')),
    ]) })
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 10)))
    const view = { get state() { return state }, isDestroyed: false,
      dispatch(tr: import('prosemirror-state').Transaction) { state = state.apply(tr) } }
    function pasteImage(name: string) {
      assert.equal(mediaPlugin.props.handlePaste!.call(mediaPlugin, view as never,
        { clipboardData: { files: [{ type: 'image/png', name }] } } as never, Slice.empty), true)
    }
    pasteImage('pic.png')
    assert.equal(readingFiles(), true, 'sync has to wait')
    view.dispatch(state.tr.insertText('new ', 3))
    finish!()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(readingFiles(), false)
    state.doc.check()
    assert.equal(state.doc.child(1).textContent, 'new before ')
    assert.equal(state.doc.child(2).type, schema.nodes.image)
    assert.equal(state.doc.lastChild!.textContent, 'after')

    const image = state.doc.child(2)
    const pos = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize
    view.dispatch(state.tr.setSelection(new EdgeCaret(state.doc.resolve(pos), 'left')))
    pasteImage('first.png')
    view.dispatch(state.tr.insertText('prefix ', 3))
    finish!()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(state.doc.child(3), image)
    assert.equal(state.selection.toJSON().side, 'right')

    pasteImage('second.png')
    finish!()
    await new Promise(resolve => setTimeout(resolve, 0))
    state.doc.check()
    assert.deepEqual([2, 3, 4].map(i => state.doc.child(i).attrs.alt), ['first.png', 'second.png', 'pic.png'])
    assert.equal(state.doc.child(4), image)
    assert.equal(state.selection.$head.nodeBefore, state.doc.child(3))

    const n = schema.nodes
    const list = n.bullet_list.create(null, n.list_item.create(null, schema.text('item')))
    const listStart = state.doc.content.size
    view.dispatch(state.tr.insert(listStart, list))
    const dropView = { get state() { return state }, dispatch: view.dispatch, posAtCoords: () => ({ pos: listStart + 3 }) }
    assert.ok(mediaPlugin.props.handleDrop!.call(mediaPlugin, dropView as never,
      { dataTransfer: { files: [{ type: 'image/png', name: 'dropped.png' }] } } as never, Slice.empty, false))
    view.dispatch(state.tr.insertText('shift ', 3))
    finish!()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(state.doc.lastChild!.attrs.alt, 'dropped.png')
    assert.equal(state.doc.child(state.doc.childCount - 2), list)
  } finally {
    globalThis.FileReader = previousReader
  }
})
