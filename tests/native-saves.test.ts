import assert from 'node:assert/strict'
import test from 'node:test'
import { groupedSaves, imageSender } from '../src/native-saves.ts'
import { schema } from '../src/schema.ts'

test('saves the first edit at once and groups the ones that follow', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let sent = 0
  const saves = groupedSaves(() => { sent++ })
  saves.edited()
  assert.equal(sent, 1)
  for (let i = 0; i < 5; i++) saves.edited()
  assert.equal(sent, 1)
  assert.equal(saves.waiting, true)
  t.mock.timers.tick(1000)
  assert.equal(sent, 2)
  // Steady typing keeps being saved.
  saves.edited()
  t.mock.timers.tick(1000)
  assert.equal(sent, 3)
  t.mock.timers.tick(5000)
  assert.equal(sent, 3)
  saves.edited()
  assert.equal(sent, 4)
})

test('flushing sends a waiting edit once, and clearing drops it', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let sent = 0
  const saves = groupedSaves(() => { sent++ })
  saves.flush()
  assert.equal(sent, 0)
  saves.edited()
  saves.edited()
  saves.flush()
  assert.equal(sent, 2)
  t.mock.timers.tick(5000)
  assert.equal(sent, 2)
  saves.edited()
  saves.edited()
  saves.clear()
  t.mock.timers.tick(5000)
  assert.equal(sent, 3)
})

test('sends each embedded image once and leaves the document alone', () => {
  const src = 'data:image/png;base64,AAAA'
  const web = 'https://example.com/a.png'
  const image = (src: string) => schema.nodes.image.create({ src, alt: '' })
  const doc = schema.nodes.doc.create(null, [schema.nodes.title.create(), image(src), image(web), image(src)])
  const before = JSON.stringify(doc.toJSON())
  const send = imageSender()
  const first = send(doc)
  const [name] = Object.keys(first.images!)
  assert.deepEqual(first.images, { [name]: src })
  assert.deepEqual(first.doc.content.slice(1).map((node: any) => node.attrs.src), [name, web, name])
  assert.deepEqual(send(doc).images, {})
  assert.equal(JSON.stringify(doc.toJSON()), before)
  assert.equal(send(schema.nodes.doc.create(null, [schema.nodes.title.create()])).images, undefined)
})
