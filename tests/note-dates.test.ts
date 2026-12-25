import assert from 'node:assert/strict'
import test from 'node:test'
import { noteDateGroup } from '../src/note-dates.ts'

test('sidebar groups use local calendar days, including across year boundaries', () => {
  const today = new Date(2026, 0, 5, 0, 1)
  for (const [age, expected] of [[0, 'Today'], [1, 'Yesterday'], [2, 'Previous 7 Days'],
    [7, 'Previous 7 Days'], [8, 'Previous 30 Days'], [30, 'Previous 30 Days'], [31, '2025']] as const) {
    assert.equal(noteDateGroup(new Date(2026, 0, 5 - age, 23, 59), today), expected)
  }
  const february = new Date(2026, 1, 10)
  assert.equal(noteDateGroup(february, new Date(2026, 11, 4)), february.toLocaleString(undefined, { month: 'long' }))
})
