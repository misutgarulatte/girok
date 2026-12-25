import { insertTabAtEdge } from './block-edge.ts'
import { selectProgressively } from './selection.ts'
import { editLink, insertImageDialog, openLink, removeLink } from './media.ts'
import type { Attrs, Mark, MarkType, Node, NodeType } from 'prosemirror-model'
import { NodeSelection, Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import type { Command, EditorState, Transaction } from 'prosemirror-state'
import { chainCommands, createParagraphNear, liftEmptyBlock, splitBlock, toggleMark } from 'prosemirror-commands'
import { undo, redo } from 'prosemirror-history'
import { undoInputRule } from 'prosemirror-inputrules'
import { backspaceAtListStart, changeListIndent, enterListItem, toggleList } from './list-commands.ts'
import { schema } from './schema.ts'
import type { HighlightColor } from './schema.ts'
import {
  insertTable, insertTableColumn, deleteTableColumn, insertTableRow, deleteTableRow,
  nextTableCell, previousTableCell, tableCellBelow,
} from './table-commands.ts'

export const highlightKey = new PluginKey<HighlightColor>('lastHighlightColor')
export const highlightPlugin = new Plugin<HighlightColor>({
  key: highlightKey,
  state: {
    init: () => 'yellow',
    apply(tr, color) {
      return tr.getMeta(highlightKey) ?? color
    },
  },
})

const indentList = changeListIndent(1)
const outdentList = changeListIndent(-1)

const insertTab: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection) || state.selection.$from.parent.type === schema.nodes.list_item) return false
  if (dispatch) dispatch(state.tr.insertText('\t').scrollIntoView())
  return true
}

function toggleBlockFormat(type: NodeType, attrs: Attrs = {}): Command {
  return (state, dispatch) => {
    const { $from, $to, ranges } = state.selection
    if ($from.parent.type === schema.nodes.math_inline && $from.sameParent($to)) return false

    const blocks = new Map<number, Node>()
    for (const { $from, $to } of ranges) {
      state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent, index) => {
        if (!node.isTextblock) return
        if (parent?.canReplaceWith(index, index + 1, type)) blocks.set(pos, node)
        return false
      })
    }
    if (!blocks.size) return false

    const bodyAttrs = (node: Node) => ({ align: node.attrs.align ?? 'left' })
    const formatAttrs = (node: Node) => type === schema.nodes.heading
      ? { ...attrs, ...bodyAttrs(node) } : attrs
    const formatted = [...blocks.values()].every(node => node.hasMarkup(type, formatAttrs(node)))
    const target = formatted ? schema.nodes.paragraph : type
    if (!dispatch) return true

    const tr = state.tr
    for (const [pos, node] of blocks) {
      if (target.spec.code) {
        // Unwrap incompatible inline atoms before setBlockType removes them.
        node.forEach((child, offset) => {
          if (child.isText || child.type === schema.nodes.hard_break) return
          const from = pos + 1 + offset
          tr.replaceWith(tr.mapping.map(from), tr.mapping.map(from + child.nodeSize),
            child.textContent ? schema.text(child.textContent) : [])
        })
      }
      const inside = tr.mapping.map(pos) + 1
      tr.setBlockType(inside, inside, target, formatted ? bodyAttrs(node) : formatAttrs(node))
    }
    dispatch(tr.scrollIntoView())
    return true
  }
}

const toggleBlockAlignment: Command = (state, dispatch) => {
  const blocks = new Map<number, Node>()
  const { paragraph, heading, image } = schema.nodes
  for (const { $from, $to } of state.selection.ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
      if (node.type === image || (parent === state.doc && (node.type === paragraph || node.type === heading))) {
        blocks.set(pos, node)
      }
      return !node.inlineContent
    })
  }
  if (!blocks.size) return false
  if (dispatch) {
    const align = [...blocks.values()].every(node => node.attrs.align === 'center') ? 'left' : 'center'
    const tr = state.tr
    for (const [pos, node] of blocks) {
      if (node.attrs.align !== align) tr.setNodeAttribute(pos, 'align', align)
    }
    dispatch(tr.setStoredMarks(state.storedMarks).scrollIntoView())
  }
  return true
}

interface MarkChange { remove: boolean; parts: { node: Node; from: number; to: number }[] }

// What a mark would be added to, or, for a toggle that's already on everywhere, removed from.
function markChange(state: EditorState, mark: Mark, toggle: boolean): MarkChange {
  const add: MarkChange['parts'] = []
  const marked: MarkChange['parts'] = []
  for (const { $from, $to } of state.selection.ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
      if (!node.isInline) return
      if (!parent?.type.allowsMarkType(mark.type) ||
          (node.type === schema.nodes.tag && mark.type !== schema.marks.code)) return false
      const from = Math.max(pos, $from.pos)
      const to = Math.min(pos + node.nodeSize, $to.pos)
      if (!node.isText && (from !== pos || to !== pos + node.nodeSize)) return false
      if (toggle && mark.type.isInSet(node.marks)) marked.push({ node, from, to })
      else if (mark.addToSet(node.marks) !== node.marks) add.push({ node, from, to })
      return false
    })
  }
  return add.length ? { remove: false, parts: add } : { remove: true, parts: marked }
}

function changeMarks(tr: Transaction, mark: Mark, { remove, parts }: MarkChange) {
  for (const { node, from, to } of parts) {
    if (remove) node.isText ? tr.removeMark(from, to, mark.type) : tr.removeNodeMark(from, mark.type)
    else node.isText ? tr.addMark(from, to, mark) : tr.addNodeMark(from, mark)
  }
}

function setHighlightColor(color: HighlightColor): Command {
  return (state, dispatch) => {
    const { $to } = state.selection
    if ($to.depth && $to.node(1).type === schema.nodes.title) return false
    if (!dispatch) return true
    const tr = state.tr.setMeta(highlightKey, color)
    const mark = schema.marks.highlight.create({ color })
    if (state.selection.empty) {
      if (state.selection.$from.parent.type.allowsMarkType(schema.marks.highlight)) tr.addStoredMark(mark)
    } else {
      changeMarks(tr, mark, markChange(state, mark, false))
    }
    dispatch(tr.scrollIntoView())
    return true
  }
}

function toggleInlineMark(type: MarkType, attrs?: Attrs): Command {
  return (state, dispatch) => {
    if (state.selection.empty) return toggleMark(type, attrs)(state, dispatch)
    const mark = type.create(attrs)
    const change = markChange(state, mark, true)
    if (!change.parts.length) return false
    if (!dispatch) return true
    const tr = state.tr
    changeMarks(tr, mark, change)
    if (type === schema.marks.code) {
      const links = new Map<number, Node>()
      for (const { $from, $to } of state.selection.ranges) {
        tr.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
          if (node.type === schema.nodes.link && type.isInSet(node.marks)) links.set(pos, node)
        })
      }
      for (const [pos, node] of [...links].sort(([a], [b]) => b - a)) {
        tr.replaceWith(pos, pos + node.nodeSize, schema.text(node.attrs.label, node.marks))
      }
    }
    dispatch(tr.scrollIntoView())
    return true
  }
}

const toggleHighlight: Command = (state, dispatch, view) =>
  toggleInlineMark(schema.marks.highlight, { color: highlightKey.getState(state) })(state, dispatch, view)

const insertInlineMath: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type.spec.code) return false
  const { from, to, $from } = state.selection
  if (!$from.sameParent(state.selection.$to)) return false
  if (!$from.parent.canReplaceWith($from.index(), $from.indexAfter(), schema.nodes.math_inline)) return false
  if (dispatch) {
    const source = state.doc.textBetween(from, to, '\n')
    const node = schema.nodes.math_inline.create(null, source ? schema.text(source) : null)
    const tr = state.tr.replaceSelectionWith(node, false)
    tr.setSelection(source ? NodeSelection.create(tr.doc, from) : TextSelection.create(tr.doc, from + 1))
    dispatch(tr.scrollIntoView())
  }
  return true
}

function inlineMathRange({ selection: { $from, $to } }: EditorState) {
  if (!$from.sameParent($to)) return null
  if ($from.parent.type === schema.nodes.math_inline) {
    return { start: $from.before(), end: $from.after(), node: $from.parent }
  }
  const node = $from.nodeAfter
  if (node?.type === schema.nodes.math_inline && $to.pos === $from.pos + node.nodeSize) {
    return { start: $from.pos, end: $to.pos, node }
  }
  return null
}

const toggleInlineMath: Command = (state, dispatch) => {
  const formula = inlineMathRange(state)
  if (!formula) return insertInlineMath(state, dispatch)
  if (state.selection.$from.parent === formula.node && formula.node.content.size) {
    return commitMath(state, dispatch)
  }
  if (dispatch) {
    const { start, node } = formula
    const { anchor, head, $from } = state.selection
    const inside = $from.parent === node
    const tr = state.tr.replaceWith(start, formula.end, node.content)
    const end = start + node.content.size
    const newAnchor = inside ? anchor - 1 : anchor === start ? start : end
    const newHead = inside ? head - 1 : head === start ? start : end
    dispatch(tr.setSelection(TextSelection.create(tr.doc, newAnchor, newHead)).scrollIntoView())
  }
  return true
}

// Reuse an immediately following paragraph in the same container.
function continueAt(tr: Transaction, pos: number, dispatch?: Parameters<Command>[1]) {
  if (tr.doc.nodeAt(pos)?.type !== schema.nodes.paragraph) {
    const $pos = tr.doc.resolve(pos)
    if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), schema.nodes.paragraph)) return false
    tr.insert(pos, schema.nodes.paragraph.create())
  }
  if (dispatch) dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView())
  return true
}

const commitMath: Command = (state, dispatch) => {
  const { $from } = state.selection
  if ($from.parent.type === schema.nodes.math_block) return continueAt(state.tr, $from.after(), dispatch)
  if ($from.parent.type !== schema.nodes.math_inline) return false
  if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, $from.after())).scrollIntoView())
  return true
}

const continueAfterBlock: Command = (state, dispatch) => {
  const { $to } = state.selection
  return continueAt(state.tr, $to.depth ? $to.after(1) : $to.pos, dispatch)
}

const enterBody: Command = (state, dispatch) => {
  const { $from, $to } = state.selection
  if ($from.parent.type !== schema.nodes.title || !$from.sameParent($to)) return false
  const tr = state.tr.deleteSelection()
  const cursor = tr.selection.$from
  if (cursor.parentOffset === cursor.parent.content.size) return continueAt(tr, cursor.after(), dispatch)
  if (dispatch) dispatch(tr.split(cursor.pos, 1, [{ type: schema.nodes.paragraph }]).scrollIntoView())
  return true
}

function sourceNewline(indent: boolean): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection
    const code = $from.parent.type === schema.nodes.code_block
    if ((!code && $from.parent.type !== schema.nodes.math_block) || !$from.sameParent($to)) return false
    const before = $from.parent.textContent.slice(0, $from.parentOffset)
    const whitespace = code && indent ? before.slice(before.lastIndexOf('\n') + 1).match(/^[\t ]*/)?.[0] ?? '' : ''
    if (dispatch) dispatch(state.tr.insertText('\n' + whitespace).scrollIntoView())
    return true
  }
}

const insertLineBreak: Command = (state, dispatch) => {
  const { $from } = state.selection
  if (!$from.parent.canReplaceWith($from.index(), $from.indexAfter(), schema.nodes.hard_break)) return false
  if (dispatch) dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
  return true
}

function afterInlineMath(command: Command): Command {
  return (state, dispatch, view) => {
    const formula = inlineMathRange(state)
    if (formula) state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, formula.end)))
    return command(state, dispatch, view)
  }
}

export const commands = {
  selectProgressively,
  editLink,
  openLink,
  insertImage: insertImageDialog,
  removeLink,
  toggleBold: toggleInlineMark(schema.marks.strong),
  toggleItalic: toggleInlineMark(schema.marks.em),
  toggleBlockAlignment,
  toggleHeading: toggleBlockFormat(schema.nodes.heading, { level: 1 }),
  toggleSubheading: toggleBlockFormat(schema.nodes.heading, { level: 2 }),
  toggleBulletList: toggleList(schema.nodes.bullet_list),
  toggleOrderedList: toggleList(schema.nodes.ordered_list),
  toggleInlineCode: toggleInlineMark(schema.marks.code),
  toggleCodeBlock: toggleBlockFormat(schema.nodes.code_block),
  toggleInlineMath,
  toggleBlockMath: toggleBlockFormat(schema.nodes.math_block),
  commitMath,
  toggleHighlight,
  highlightYellow: setHighlightColor('yellow'),
  highlightGreen: setHighlightColor('green'),
  highlightBlue: setHighlightColor('blue'),
  highlightPink: setHighlightColor('pink'),
  highlightPurple: setHighlightColor('purple'),
  insertTable,
  insertTableColumn,
  deleteTableColumn,
  insertTableRow,
  deleteTableRow,
  nextTableCell,
  previousTableCell,
  tableCellBelow,
  indentList,
  outdentList,
  tab: chainCommands(nextTableCell, insertTabAtEdge, indentList, insertTab),
  shiftTab: chainCommands(previousTableCell, outdentList),
  enter: afterInlineMath(chainCommands(enterBody, sourceNewline(true), tableCellBelow,
    enterListItem, createParagraphNear, liftEmptyBlock, splitBlock)),
  shiftEnter: afterInlineMath(chainCommands(sourceNewline(false), insertLineBreak)),
  continueAfterBlock,
  undoInputRule,
  backspaceAtListStart,
  undo,
  redo,
} satisfies Record<string, Command>

export type CommandName = keyof typeof commands
