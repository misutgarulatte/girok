import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState, TextSelection } from 'prosemirror-state'
import { headingFolds, headingFoldsKey } from '../src/heading-folds.ts'
import { schema } from '../src/schema.ts'

const n = schema.nodes
const body = n.paragraph.create(null, schema.text('body'))
const heading = (level: number) => n.heading.create({ level }, schema.text('Heading'))

function fixture() {
  const doc = n.doc.create(null, [n.title.create(), heading(1), heading(2), body, heading(1)])
  return EditorState.create({ doc, plugins: [headingFolds] })
}

test('parent folds preserve nested folds and stop at the next peer heading', () => {
  let state = fixture()
  const initial = state.doc
  const [parent, child] = headingFoldsKey.getState(state)!.sections
  assert.equal(headingFoldsKey.getState(state)!.sections.length, 2)
  assert.equal(parent.end, child.end)
  assert.equal(state.doc.nodeAt(parent.end)?.type, n.heading)
  function toggle(pos: number) { state = state.apply(state.tr.setMeta(headingFoldsKey, pos)) }
  function hidden() {
    return headingFoldsKey.getState(state)!.decorations.find().filter(d => d.from < d.to && d.type.attrs.class === 'folded-content').map(d => d.from)
  }
  toggle(child.pos)
  toggle(parent.pos)
  assert.deepEqual(hidden(), [child.pos, child.start])
  toggle(parent.pos)
  assert.deepEqual(hidden(), [child.start])
  assert.equal(state.doc, initial)
})

test('folds follow edits, reveal a selected body, and disappear with deleted headings', () => {
  let state = fixture()
  const [parent] = headingFoldsKey.getState(state)!.sections
  state = state.apply(state.tr.setMeta(headingFoldsKey, parent.pos))
  state = state.apply(state.tr.insert(parent.pos, body))
  const pos = parent.pos + body.nodeSize
  assert.deepEqual([...headingFoldsKey.getState(state)!.folded], [pos])
  const inside = headingFoldsKey.getState(state)!.sections[0].start + 1
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, inside)))
  assert.equal(headingFoldsKey.getState(state)!.folded.size, 0)
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos + 1)).setMeta(headingFoldsKey, pos))
  state = state.apply(state.tr.delete(pos, pos + state.doc.nodeAt(pos)!.nodeSize))
  assert.equal(headingFoldsKey.getState(state)!.folded.size, 0)
})
