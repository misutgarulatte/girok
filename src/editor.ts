import { mediaPlugin, linkInputRule } from './media.ts'
import { headingFolds } from './heading-folds.ts'
import { history } from 'prosemirror-history'
import { inputRules } from 'prosemirror-inputrules'
import { tableEditing } from 'prosemirror-tables'
import { listInputRules, orderedNumbering } from './list-commands.ts'
import { highlightPlugin } from './commands.ts'
import { editorKeymaps } from './keymaps.ts'
import { tableHistory } from './table-commands.ts'
import { mathEditing } from './math-view.ts'
import { blockEdge } from './block-edge.ts'
import { inlineBlockPaste } from './inline-block-paste.ts'
import { Plugin } from 'prosemirror-state'
import type { Node } from 'prosemirror-model'
import { Decoration, DecorationSet } from 'prosemirror-view'

function headingStrokes(doc: Node) {
  const { nodes, marks } = doc.type.schema
  const strokes: Decoration[] = []
  doc.forEach((block, pos) => {
    const isTitle = block.type === nodes.title
    if (!isTitle && block.type !== nodes.heading) return

    block.forEach((node, offset) => {
      if (!node.text || (!isTitle && !marks.strong.isInSet(node.marks))) return
      for (const match of node.text.matchAll(/\p{Script=Hangul}+/gu)) {
        const from = pos + 1 + offset + match.index
        strokes.push(Decoration.inline(from, from + match[0].length, { class: 'hangul-stroke' }))
      }
    })
  })
  return DecorationSet.create(doc, strokes)
}

const headingTypography = new Plugin<DecorationSet>({
  state: {
    init: (_, state) => headingStrokes(state.doc),
    apply: (tr, strokes) => tr.docChanged ? headingStrokes(tr.doc) : strokes,
  },
  props: {
    decorations(state) { return this.getState(state) },
  },
})

export function editorPlugins() {
  return [
    history(),
    headingTypography,
    headingFolds,
    highlightPlugin,
    mediaPlugin,
    inputRules({ rules: [linkInputRule, ...listInputRules] }),
    orderedNumbering,
    mathEditing,
    blockEdge,
    ...editorKeymaps(),
    inlineBlockPaste,
    tableEditing({ allowTableNodeSelection: true }),
    tableHistory,
  ]
}
