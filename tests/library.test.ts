import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { newNote, notePreview, openLibrary, readNoteDocument } from '../src/library.ts'
import { schema } from '../src/schema.ts'

test('an empty library saves and reloads a note', async () => {
  const library = await openLibrary()
  assert.equal(library.notes.size, 0)
  const note = newNote()
  const { ordered_list, list_item } = schema.nodes
  const list = ordered_list.create({ order: 7 }, [
    list_item.create(null, schema.text('#draft Parent')),
    list_item.create({ indent: 1, orderStart: 3 }, schema.text('Child')),
  ])
  note.doc = schema.topNodeType.create(null, [note.doc.firstChild!, list])
  note.foldedHeadings = [2]
  await library.save(note)
  const reopened = (await openLibrary()).notes.get(note.id)
  assert.ok(reopened?.doc.eq(note.doc))
  assert.equal(reopened.modified, note.modified)
  assert.equal(reopened.pinned, note.pinned)
  assert.deepEqual(reopened.foldedHeadings, note.foldedHeadings)
  await library.remove(note.id)
  assert.equal((await openLibrary()).notes.size, 0)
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
