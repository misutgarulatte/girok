import { Plugin, TextSelection } from 'prosemirror-state'
import type { Command, EditorState, Transaction } from 'prosemirror-state'
import { closeHistory } from 'prosemirror-history'
import {
  CellSelection, TableMap, selectionCell, isInTable, addColumn, removeColumn, rowIsHeader,
} from 'prosemirror-tables'
import { schema } from './schema.ts'

const isolateHistoryMeta = 'girok.isolateHistory'
export function isolateHistory(tr: Transaction) {
  return closeHistory(tr).setMeta(isolateHistoryMeta, true)
}

// Close history on both sides of a structural edit, isolating it from typing.
export const tableHistory = new Plugin({
  appendTransaction: (transactions, _old, state) =>
    transactions.some(tr => tr.getMeta(isolateHistoryMeta)) ? closeHistory(state.tr) : null,
})

export function tableContext(state: EditorState) {
  if (!isInTable(state)) return null
  const $cell = state.selection instanceof CellSelection ? state.selection.$headCell : selectionCell(state)
  const table = $cell.node(-1)
  const start = $cell.start(-1)
  const map = TableMap.get(table)
  const rect = map.findCell($cell.pos - start)
  return { table, start, map, rect, row: rect.top, column: rect.left, $cell }
}

type TableContext = NonNullable<ReturnType<typeof tableContext>>

function rowPosition({ table, start }: TableContext, row: number) {
  let pos = start
  for (let i = 0; i < row; i++) pos += table.child(i).nodeSize
  return pos
}

// The library's own addRow and removeRow lose cells beside a merged one, so these two take their place.
function insertRow(tr: Transaction, context: TableContext, row: number) {
  const { table, start, map } = context
  const reference = rowIsHeader(map, table, row - 1) ? row : row - 1
  const cells = []
  for (let column = 0; column < map.width; column++) {
    const index = row * map.width + column
    const offset = map.map[index]
    if (offset === map.map[index - map.width]) {
      const cell = table.nodeAt(offset)!
      tr.setNodeAttribute(start + offset, 'rowspan', cell.attrs.rowspan + 1)
      column += cell.attrs.colspan - 1
    } else {
      const referenceOffset = map.map[reference * map.width + column]
      const type = referenceOffset === undefined ? schema.nodes.table_cell : table.nodeAt(referenceOffset)!.type
      cells.push(type.create())
    }
  }
  tr.insert(rowPosition(context, row), schema.nodes.table_row.create(null, cells))
}

function removeSpanningRow(tr: Transaction, context: TableContext) {
  // Cells that start in the deleted row may still cover part of the next row.
  const { table, start, map, row } = context
  const from = rowPosition(context, row)
  const to = from + table.child(row).nodeSize
  tr.delete(from, to)
  const seen = new Set<number>()
  for (let column = 0; column < map.width; column++) {
    const offset = map.map[row * map.width + column]
    if (seen.has(offset)) continue
    seen.add(offset)
    const cell = table.nodeAt(offset)!
    if (cell.attrs.rowspan === 1) continue
    const attrs = { ...cell.attrs, rowspan: cell.attrs.rowspan - 1 }
    if (start + offset < from) {
      tr.setNodeMarkup(tr.mapping.map(start + offset), undefined, attrs)
    } else {
      const next = start + map.positionAt(row + 1, column, table)
      tr.insert(tr.mapping.map(next), cell.type.create(attrs, cell.content, cell.marks))
    }
  }
}

function changeTableSize(axis: 'column' | 'row', insert: boolean): Command {
  return (state, dispatch) => {
    const context = tableContext(state)
    if (!context) return false
    const { map, table, start, rect, row, column, $cell } = context
    const width = axis === 'column'
    if (!insert && (width ? map.width : map.height) === 1) return false
    if (!dispatch) return true

    const tr = state.tr
    const tableRect = { ...rect, map, table, tableStart: start }
    if (insert) {
      const selection = state.selection
      if (selection instanceof CellSelection || !selection.$from.sameParent(selection.$to)) {
        tr.setSelection(TextSelection.create(tr.doc, $cell.pos + 1))
      }
      if (width) addColumn(tr, tableRect, rect.right)
      else insertRow(tr, context, rect.bottom)
    } else {
      if (width) removeColumn(tr, tableRect, column)
      else removeSpanningRow(tr, context)
      const remaining = TableMap.get(tr.doc.nodeAt(start - 1)!)
      const targetRow = Math.min(row, remaining.height - 1)
      const targetColumn = Math.min(column, remaining.width - 1)
      const cell = remaining.map[targetRow * remaining.width + targetColumn]
      tr.setSelection(TextSelection.create(tr.doc, start + cell + 1)).scrollIntoView()
    }
    dispatch(isolateHistory(tr))
    return true
  }
}

export const insertTableColumn = changeTableSize('column', true)
export const deleteTableColumn = changeTableSize('column', false)
export const insertTableRow = changeTableSize('row', true)
export const deleteTableRow = changeTableSize('row', false)

export const insertTable: Command = (state, dispatch) => {
  if (isInTable(state)) return false
  // Add after the current top-level block, preserving the title and body text.
  const { $from } = state.selection
  if ($from.depth === 0) return false
  const cell = () => schema.nodes.table_cell.create()
  const row = () => schema.nodes.table_row.create(null, [cell(), cell()])
  const table = schema.nodes.table.create(null, [row(), row()])
  const pos = $from.after(1)
  if (dispatch) {
    const tr = state.tr.insert(pos, table)
    tr.setSelection(TextSelection.create(tr.doc, pos + 3))
    dispatch(isolateHistory(tr).scrollIntoView())
  }
  return true
}

function moveToCell(direction: 'next' | 'previous' | 'below'): Command {
  return (state, dispatch) => {
    const context = tableContext(state)
    if (!context) return false
    if (!dispatch) return true
    const { map, start, rect, column, $cell } = context
    const tr = state.tr
    let cell: number | undefined
    if (direction === 'below') {
      cell = map.map[rect.bottom * map.width + column]
    } else {
      const cells = map.cellsInRect({ top: 0, left: 0, bottom: map.height, right: map.width })
      const index = cells.indexOf($cell.pos - start)
      cell = cells[index + (direction === 'next' ? 1 : -1)]
      if (cell === undefined && direction === 'previous') return true
    }
    if (cell === undefined) {
      insertRow(tr, context, map.height)
      const expanded = TableMap.get(tr.doc.nodeAt(start - 1)!)
      cell = expanded.map[map.height * expanded.width + (direction === 'below' ? column : 0)]
      isolateHistory(tr)
    }
    tr.setSelection(TextSelection.create(tr.doc, start + cell + 1))
    dispatch(tr.scrollIntoView())
    return true
  }
}

export const nextTableCell = moveToCell('next')
export const previousTableCell = moveToCell('previous')
export const tableCellBelow = moveToCell('below')
