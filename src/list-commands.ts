import type { Node, NodeType } from 'prosemirror-model'
import { AllSelection, Plugin, Selection, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { Command } from 'prosemirror-state'
import { splitBlockAs } from 'prosemirror-commands'
import { InputRule } from 'prosemirror-inputrules'
import { schema } from './schema.ts'

const { bullet_list, ordered_list, list_item, paragraph } = schema.nodes

function isList(node: Node) {
  return node.type === bullet_list || node.type === ordered_list
}

function listLevels(list: Node) {
  const levels: number[] = []
  list.forEach((item, _offset, index) => levels.push(Math.min(item.attrs.indent, (levels[index - 1] ?? -1) + 1)))
  return levels
}

function listNumbers(list: Node) {
  const levels = listLevels(list)
  const next = [list.attrs.order as number]
  const numbers: number[] = []
  list.forEach((item, _offset, index) => {
    const level = levels[index]
    const number = next[level] ?? item.attrs.orderStart ?? 1
    numbers.push(number)
    next[level] = number + 1
    next.length = level + 1
  })
  return { numbers, nextRoot: next[0] }
}

function numberedItems(doc: Node) {
  const decorations: Decoration[] = []
  doc.forEach((node, pos) => {
    if (node.type !== ordered_list) return
    const { numbers } = listNumbers(node)
    let expected = node.attrs.order
    node.forEach((item, offset, index) => {
      if (numbers[index] !== expected) {
        const from = pos + 1 + offset
        decorations.push(Decoration.node(from, from + item.nodeSize, { value: String(numbers[index]) }))
      }
      expected = numbers[index] + 1
    })
  })
  return DecorationSet.create(doc, decorations)
}

export const orderedNumbering = new Plugin<DecorationSet>({
  state: {
    init: (_, state) => numberedItems(state.doc),
    apply: (tr, decorations) => tr.docChanged ? numberedItems(tr.doc) : decorations,
  },
  props: { decorations(state) { return this.getState(state) } },
})

export function toggleList(type: NodeType): Command {
  return (state, dispatch) => {
    const { doc, selection } = state
    const { from, to } = selection
    if ((!selection.$from.depth && selection.empty) || selection.$from.parent.type === schema.nodes.math_inline) return false
    const hits = (pos: number, node: Node) => pos < to && pos + node.nodeSize > from

    const blocks: { node: Node; pos: number; list?: Node; number?: number }[] = []
    let start = -1
    let end = 0
    doc.nodesBetween(from, to, (node, pos) => {
      if (start < 0) start = pos
      end = pos + node.nodeSize
      if (isList(node)) {
        const numbers = node.type === ordered_list ? listNumbers(node).numbers : undefined
        node.forEach((item, offset, index) => blocks.push({ node: item, pos: pos + 1 + offset, list: node, number: numbers?.[index] }))
      } else {
        blocks.push({ node, pos })
      }
      return false
    })
    const selected = blocks.filter(({ node, pos, list }) => (list || node.type === paragraph) && hits(pos, node))
    if (!selected.length) return false
    if (!dispatch) return true

    const unwrap = selected.every(block => block.list?.type === type)
    const changed = new Set(selected)
    const content: Node[] = []
    let run: { type: NodeType; list?: Node; order: number; items: Node[] } | undefined
    let nextPos = start
    let mappedFrom = start
    let mappedTo: number | undefined
    function finishRun() {
      if (!run) return
      content.push(run.type.create(run.type === ordered_list ? { order: run.order } : null, run.items))
      nextPos++
      run = undefined
    }
    for (const block of blocks) {
      const { node, pos, list, number } = block
      const convert = changed.has(block) && (unwrap || list?.type !== type)
      const target = convert ? (unwrap ? undefined : type) : list?.type
      const origin = convert ? undefined : list
      if (run && (run.list !== origin || run.type !== target)) finishRun()
      if (target && !run) {
        run = { type: target, list: origin, order: (origin ? number : undefined) ?? 1, items: [] }
        nextPos++
      }
      if (pos <= from && from < pos + node.nodeSize) {
        mappedFrom = nextPos + Math.max(Number(node.isTextblock), from - pos)
      }
      if (pos < to && to <= pos + node.nodeSize) {
        mappedTo = nextPos + Math.min(node.nodeSize - Number(node.isTextblock), to - pos)
      }
      const result = !convert ? node : (target ? list_item : paragraph)
        .create(target && list ? { indent: node.attrs.indent } : null, node.content)
      if (run) run.items.push(result)
      else content.push(result)
      nextPos += result.nodeSize
    }
    finishRun()

    const tr = state.tr.replaceWith(start, end, content)
    const $from = tr.doc.resolve(mappedFrom)
    const $to = tr.doc.resolve(mappedTo ?? nextPos)
    tr.setSelection(selection instanceof AllSelection ? new AllSelection(tr.doc) : selection.anchor <= selection.head
      ? TextSelection.between($from, $to) : TextSelection.between($to, $from))
    dispatch(tr.setStoredMarks(state.storedMarks).scrollIntoView())
    return true
  }
}

export function changeListIndent(direction: 1 | -1): Command {
  return (state, dispatch) => {
    const tr = state.tr
    const { from, to } = state.selection
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!isList(node)) return false
      const levels = listLevels(node)
      const updated = levels.slice()
      let movedThrough = -1
      node.forEach((item, offset, index) => {
        const at = pos + 1 + offset
        if (at >= to || at + item.nodeSize <= from || index <= movedThrough) return
        const level = levels[index]
        if (direction < 0 ? item.attrs.indent === 0 : level > (updated[index - 1] ?? -1)) return
        const target = Math.max(0, level + direction)
        updated[index] = target
        tr.setNodeAttribute(at, 'indent', target)
        if (item.attrs.orderStart !== null) tr.setNodeAttribute(at, 'orderStart', null)
        // Keep existing children attached when moving their parent.
        let childPos = at + item.nodeSize
        for (let child = index + 1; child < levels.length && levels[child] > level; child++) {
          updated[child] = levels[child] + target - level
          tr.setNodeAttribute(childPos, 'indent', updated[child])
          childPos += node.child(child).nodeSize
          movedThrough = child
        }
      })
      return false
    })
    if (!tr.docChanged) return false
    if (dispatch) dispatch(tr.scrollIntoView())
    return true
  }
}

const splitItem = splitBlockAs(node => ({ type: node.type, attrs: { indent: node.attrs.indent } }))

export const enterListItem: Command = (state, dispatch) => {
  const { $from, $to, empty } = state.selection
  if ($from.parent.type !== list_item || $to.parent.type !== list_item || $from.start(-1) !== $to.start(-1)) return false
  if (empty && !$from.parent.content.size) return toggleList($from.node(-1).type)(state, dispatch)
  return splitItem(state, dispatch && (tr => {
    const marks = state.storedMarks ?? ($to.parentOffset ? $from.marks() : null)
    if (marks) tr.ensureMarks(marks)
    dispatch(tr)
  }))
}

export const backspaceAtListStart: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type !== list_item || $from.parentOffset || $from.index(-1)) return false
  return toggleList($from.node(-1).type)(state, dispatch)
}

function listInputRule(pattern: RegExp, type: NodeType) {
  return new InputRule(pattern, (state, match, from, to) => {
    const $from = state.doc.resolve(from)
    const order = Number(match[1] ?? 1)
    if (!Number.isSafeInteger(order)) return null
    if (type === ordered_list && $from.parent.type === list_item && $from.node(-1).type === ordered_list &&
        from === $from.start() && to === $from.end()) {
      const index = $from.index(-1)
      const levels = listLevels($from.node(-1))
      if (index > 0 && levels[index] > levels[index - 1]) {
        return state.tr.delete(from, to).setNodeAttribute($from.before(), 'orderStart', order)
      }
    }
    if ($from.parent.type !== paragraph) return null
    const pos = $from.before()
    const previous = state.doc.resolve(pos).nodeBefore
    const item = list_item.create(null, $from.parent.content.cut(to - $from.start()))
    const tr = state.tr.replaceWith(pos, $from.after(), type.create(type === ordered_list ? { order } : null, item))
    const join = previous?.type === type && (type === bullet_list || listNumbers(previous).nextRoot === order)
    if (join) tr.join(pos)
    return tr.setSelection(Selection.near(tr.doc.resolve(pos + (join ? 0 : 2))))
  })
}

export const listInputRules = [listInputRule(/^- $/, bullet_list), listInputRule(/^(-?\d+)\. $/, ordered_list)]
