import assert from 'node:assert/strict'
import test from 'node:test'
import { notePreview, readNoteDocument } from '../src/note-document.ts'
import { schema } from '../src/schema.ts'

test('a saved note reopens unchanged', () => {
  const { title, ordered_list, list_item } = schema.nodes
  const doc = schema.topNodeType.create(null, [title.create(), ordered_list.create({ order: 7 }, [
    list_item.create(null, schema.text('#draft Parent')),
    list_item.create({ indent: 1, orderStart: 3 }, schema.text('Child')),
  ])])
  assert.ok(readNoteDocument(JSON.parse(JSON.stringify(doc))).eq(doc))
})

test('saved tag and link leaves preserve their labels in note previews', () => {
  const doc = readNoteDocument({ type: 'doc', content: [
    { type: 'title' },
    { type: 'paragraph', content: [
      { type: 'tag', attrs: { label: '#topic' } },
      { type: 'text', text: ' ' },
      { type: 'link', attrs: { href: 'https://example.com/', label: 'Read more' } },
    ] },
  ] })
  assert.equal(doc.lastChild!.child(0).nodeSize, 1)
  assert.equal(doc.lastChild!.child(2).nodeSize, 1)
  assert.equal(notePreview(doc), '#topic Read more')
  assert.ok(readNoteDocument(doc.toJSON()).eq(doc))
})

test('a note whose image file is missing still opens', () => {
  const doc = (src: string) => ({ type: 'doc', content: [{ type: 'title' }, { type: 'image', attrs: { src } }] })
  const saved = `girok-image:${'0a'.repeat(32)}.png`
  assert.equal(readNoteDocument(doc(saved)).child(1).attrs.src, saved)
  assert.throws(() => readNoteDocument(doc('girok-image:0')))
})
