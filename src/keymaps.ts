import { closeHistory } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { chainCommands, macBaseKeymap } from 'prosemirror-commands'
import { isInTable } from 'prosemirror-tables'
import { TextSelection, Plugin } from 'prosemirror-state'
import type { Command } from 'prosemirror-state'
import { commands } from './commands.ts'

const shortcutCommands: Record<string, Command> = {
  'Meta-k': commands.editLink,
  'Meta-Shift-k': commands.insertImage,
  'Meta-u': commands.toggleBold,
  'Meta-i': commands.toggleItalic,
  'Meta-Shift-e': commands.toggleBlockAlignment,
  'Meta-Shift-h': commands.toggleHeading,
  'Meta-Shift-j': commands.toggleSubheading,
  'Meta-Shift-o': commands.toggleOrderedList,
  'Meta-Shift-i': commands.toggleBulletList,
  'Meta-;': commands.toggleInlineCode,
  'Meta-Shift-;': commands.toggleCodeBlock,
  'Meta-/': commands.toggleInlineMath,
  'Meta-Shift-/': commands.toggleBlockMath,
  'Meta-y': commands.toggleHighlight,
  'Meta-Shift-t': commands.insertTable,
  'Meta-z': commands.undo,
  'Meta-Shift-z': commands.redo,
}

// Dedicated shortcuts keep their browser defaults suppressed when the command is unavailable.
const consumeShortcut = (command: Command): Command => chainCommands(command, () => true)

const shortcuts = keymap(Object.fromEntries(
  Object.entries(shortcutCommands).map(([key, command]) => [key, consumeShortcut(command)]),
))

// Outside a table these shortcuts remain available to the host.
const tableShortcuts = keymap({
  'Meta-,': chainCommands(commands.deleteTableColumn, isInTable),
  'Meta-.': commands.insertTableColumn,
  'Meta-Shift-,': chainCommands(commands.deleteTableRow, isInTable),
  'Meta-Shift-.': commands.insertTableRow,
})

const editingKeys = keymap({
  ArrowUp: (state, dispatch, view) => {
    const cursor = state.selection instanceof TextSelection && state.selection.$cursor
    if (!cursor || cursor.depth !== 1 || cursor.parentOffset !== 0) return false
    const boundary = cursor.before()
    const previous = state.doc.resolve(boundary).nodeBefore
    if (previous?.type !== state.schema.nodes.paragraph || previous.content.size) return false
    const paragraph = view?.nodeDOM(boundary - previous.nodeSize)
    if (!(paragraph instanceof HTMLElement) || !paragraph.getClientRects().length) return false
    // WebKit can skip a visible empty paragraph immediately before a heading.
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, boundary - 1)).scrollIntoView())
    return true
  },
  'Meta-a': commands.selectProgressively,
  Enter: consumeShortcut(commands.enter),
  'Shift-Enter': consumeShortcut(commands.shiftEnter),
  'Meta-Enter': consumeShortcut(commands.continueAfterBlock),
  Tab: consumeShortcut(commands.tab),
  'Shift-Tab': consumeShortcut(commands.shiftTab),
  Escape: (_state, _dispatch, view) => {
    const note = view?.dom.closest<HTMLElement>('main.note')
    if (!note) return false
    note.focus({ preventScroll: true })
    return true
  },
  Backspace: chainCommands(commands.undoInputRule, commands.backspaceAtListStart),
})

function adjacentToken(state: Parameters<Command>[0], direction: -1 | 1) {
  const selection = state.selection
  const cursor = selection instanceof TextSelection && selection.$cursor
  if (!cursor || cursor.textOffset) return null
  const node = direction === 1 ? cursor.nodeAfter : cursor.nodeBefore
  if (!node || (node.type !== state.schema.nodes.tag && node.type !== state.schema.nodes.link)) return null
  const from = direction === 1 ? cursor.pos : cursor.pos - node.nodeSize
  return { from, to: from + node.nodeSize }
}

function atTitleBoundary(state: Parameters<Command>[0], direction: -1 | 1) {
  const selection = state.selection
  const cursor = selection instanceof TextSelection && selection.$cursor
  if (!cursor || cursor.depth !== 1) return false
  return direction === -1
    ? cursor.index(0) === 1 && cursor.parentOffset === 0
    : cursor.index(0) === 0 && cursor.parentOffset === cursor.parent.content.size
}

const deleteToken = (direction: -1 | 1): Command => (state, dispatch) => {
  const token = adjacentToken(state, direction)
  if (!token) return false
  dispatch?.(closeHistory(state.tr).delete(token.from, token.to).scrollIntoView())
  return true
}

const deletePreviousToken = deleteToken(-1)
const deleteNextToken = deleteToken(1)

const inlineTokens = new Plugin({
  props: {
    handleKeyDown(view, event) {
      if (event.isComposing || view.composing) return false
      if (event.key === 'Backspace') {
        // The macOS base keymap binds Control-Option-Backspace to forward delete.
        if (atTitleBoundary(view.state, event.ctrlKey && event.altKey ? 1 : -1)) return true
      }
      if (event.ctrlKey && event.key === 'h' && atTitleBoundary(view.state, -1)) return true
      if ((event.key === 'Delete' || ((event.altKey || event.ctrlKey) && event.key === 'd')) && atTitleBoundary(view.state, 1)) return true
      if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false
      if (event.key === 'Backspace') return deletePreviousToken(view.state, view.dispatch)
      if (event.key === 'Delete') return deleteNextToken(view.state, view.dispatch)
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false
      if (!adjacentToken(view.state, -1) && !adjacentToken(view.state, 1)) return false
      const cursor = view.state.selection.$head
      const dom = view.domAtPos(cursor.pos).node
      const element = dom instanceof Element ? dom : dom.parentElement
      const rtl = Boolean(element && getComputedStyle(element).direction === 'rtl')
      const direction = (event.key === 'ArrowRight') !== rtl ? 1 : -1
      const token = adjacentToken(view.state, direction)
      if (!token) return false
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,
        direction === 1 ? token.to : token.from)).scrollIntoView())
      return true
    },
    handleDOMEvents: {
      beforeinput(view, event) {
        if (event.isComposing || view.composing) return false
        if (event.inputType.startsWith('delete')) {
          if ((event.inputType.endsWith('Backward') && atTitleBoundary(view.state, -1)) ||
              (event.inputType.endsWith('Forward') && atTitleBoundary(view.state, 1))) {
            event.preventDefault()
            return true
          }
        }
        const command = event.inputType === 'deleteContentBackward' ? deletePreviousToken
          : event.inputType === 'deleteContentForward' ? deleteNextToken : null
        if (!command?.(view.state, view.dispatch)) return false
        event.preventDefault()
        return true
      },
    },
  },
})

export function editorKeymaps() {
  return [
    inlineTokens,
    editingKeys,
    tableShortcuts,
    shortcuts,
    keymap(macBaseKeymap),
  ]
}
