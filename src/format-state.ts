import type { MarkType, Node } from 'prosemirror-model'
import { NodeSelection } from 'prosemirror-state'
import type { EditorState } from 'prosemirror-state'
import { isInTable } from 'prosemirror-tables'
import type { CommandName } from './commands.ts'
import { schema } from './schema.ts'

const { marks, nodes } = schema
const markCommands: [CommandName, MarkType][] = [
  ['toggleBold', marks.strong], ['toggleItalic', marks.em],
  ['toggleHighlight', marks.highlight], ['toggleInlineCode', marks.code],
]

function hasMark(state: EditorState, type: MarkType) {
  const { $from, empty, ranges } = state.selection
  if (empty) return Boolean(type.isInSet(state.storedMarks ?? $from.marks()))
  let found = false
  let everywhere = true
  for (const { $from, $to } of ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, node => {
      if (!node.isText) return
      found = true
      if (!type.isInSet(node.marks)) everywhere = false
    })
  }
  return found && everywhere
}

export type BlockStyle = 'title' | 'body' | 'heading' | 'subheading' | 'bullets' | 'numbers' | 'code' | 'math'

// The style of the block that holds the selection, or null for tables, images and mixed selections.
export function blockStyle({ selection, doc }: EditorState): BlockStyle | null {
  const styles = new Set<BlockStyle | null>()
  const { $from, from, to } = selection
  if ($from.depth && selection.empty) styles.add(styleOf($from.node(1)))
  else doc.nodesBetween(from, to, node => (styles.add(styleOf(node)), false))
  return styles.size === 1 ? [...styles][0] : null
}

function styleOf({ type, attrs }: Node): BlockStyle | null {
  if (type === nodes.heading) return attrs.level === 1 ? 'heading' : 'subheading'
  return type === nodes.title ? 'title' : type === nodes.paragraph ? 'body'
    : type === nodes.bullet_list ? 'bullets' : type === nodes.ordered_list ? 'numbers'
    : type === nodes.code_block ? 'code' : type === nodes.math_block ? 'math' : null
}

// Which inline toggles are on at the selection.
export function activeFormats(state: EditorState) {
  const active = new Set<CommandName>()
  for (const [command, type] of markCommands) if (hasMark(state, type)) active.add(command)
  const { selection } = state
  const { $from } = selection
  const node = selection instanceof NodeSelection ? selection.node : null
  if (node?.type === nodes.link) active.add('editLink')
  if (node?.type === nodes.math_inline || $from.parent.type === nodes.math_inline) active.add('toggleInlineMath')
  if ((node?.isBlock ? node : $from.depth ? $from.node(1) : null)?.attrs.align === 'center') active.add('toggleBlockAlignment')
  return active
}

export type FormatContext = 'text' | 'formula' | 'code' | 'table'

// The bar offers what is useful where the cursor is.
export function formatContext(state: EditorState): FormatContext {
  const { $from, $to } = state.selection
  if ($from.sameParent($to)) {
    if ($from.parent.type === nodes.math_inline || $from.parent.type === nodes.math_block) return 'formula'
    if ($from.parent.type === nodes.code_block) return 'code'
  }
  return isInTable(state) ? 'table' : 'text'
}
