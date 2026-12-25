import type { Node } from 'prosemirror-model'
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'

interface Section {
  pos: number
  start: number
  end: number
  level: number
}

interface FoldState {
  sections: Section[]
  folded: Set<number>
  decorations: DecorationSet
}

export const headingFoldsKey = new PluginKey<FoldState>('headingFolds')

function sectionsIn(doc: Node) {
  const sections: Section[] = []
  const parents: Section[] = []
  doc.forEach((node, pos) => {
    if (node.type !== doc.type.schema.nodes.heading) return
    const level = node.attrs.level
    while (parents.length && parents[parents.length - 1].level >= level) parents.pop()!.end = pos
    const section = { pos, start: pos + node.nodeSize, end: doc.content.size, level }
    sections.push(section)
    parents.push(section)
  })
  return sections.filter(section => section.start < section.end)
}

function renderFolds(doc: Node, sections: Section[], folded: Set<number>): FoldState {
  const decorations: Decoration[] = []
  let hiddenUntil = 0
  let index = 0
  doc.forEach((node, pos) => {
    const section = sections[index]?.pos === pos ? sections[index++] : undefined
    if (pos < hiddenUntil) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'folded-content' }))
      return
    }
    if (!section) return
    const closed = folded.has(pos)
    if (closed) hiddenUntil = section.end
    decorations.push(Decoration.node(pos, section.start, { class: 'foldable-heading' }))
    const label = (closed ? 'Expand ' : 'Collapse ') + (node.textContent || 'section')
    decorations.push(Decoration.widget(pos + 1, (view, getPos) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'heading-fold'
      button.setAttribute('aria-label', label)
      button.setAttribute('aria-expanded', String(!closed))
      button.onmousedown = event => event.preventDefault()
      button.onclick = () => {
        const at = getPos()
        if (at === undefined) return
        const heading = at - 1
        const current = headingFoldsKey.getState(view.state)!.sections.find(s => s.pos === heading)
        if (!current) return
        const tr = view.state.tr.setMeta(headingFoldsKey, heading)
        if (!closed && tr.selection.to >= current.start && tr.selection.from < current.end) {
          tr.setSelection(TextSelection.create(tr.doc, current.start - 1))
        }
        const focused = button === document.activeElement
        view.dispatch(tr)
        if (focused) (view.nodeDOM(heading) as HTMLElement)?.querySelector('button')?.focus({ preventScroll: true })
      }
      return button
    }, { side: -1, key: label, stopEvent: () => true, ignoreSelection: true }))
  })
  return { sections, folded, decorations: DecorationSet.create(doc, decorations) }
}

// Reveal the hidden block before a boundary deletion can join or remove its text.
function revealBeforeDelete(view: EditorView, backward: boolean) {
  const { selection } = view.state
  if (!(selection instanceof TextSelection) || !selection.$cursor) return false
  const cursor = selection.$cursor
  if (cursor.depth !== 1 || cursor.parentOffset !== (backward ? 0 : cursor.parent.content.size)) return false
  const { sections, folded } = headingFoldsKey.getState(view.state)!
  const section = sections.find(s => folded.has(s.pos) &&
    (backward ? s.end === cursor.before() : s.start === cursor.after()))
  if (!section) return false
  view.dispatch(view.state.tr.setMeta(headingFoldsKey, section.pos))
  return true
}

export const headingFolds = new Plugin<FoldState>({
  key: headingFoldsKey,
  state: {
    init: (_, state) => renderFolds(state.doc, sectionsIn(state.doc), new Set()),
    apply(tr, previous) {
      const toggle: number | undefined = tr.getMeta(headingFoldsKey)
      const sections = tr.docChanged ? sectionsIn(tr.doc) : previous.sections
      let folded = previous.folded
      if (tr.docChanged) {
        const mapped = new Set<number>()
        for (const pos of folded) {
          const result = tr.mapping.mapResult(pos)
          if (!result.deleted) mapped.add(result.pos)
        }
        folded = new Set(sections.filter(s => mapped.has(s.pos)).map(s => s.pos))
      }
      if (toggle !== undefined) {
        folded = new Set(folded)
        if (folded.has(toggle)) folded.delete(toggle)
        else folded.add(toggle)
      } else if (folded.size && (tr.selectionSet || tr.docChanged)) {
        // Commands and undo can place the caret inside a previously hidden block.
        for (const { pos, start, end } of sections) {
          if (folded.has(pos) && [tr.selection.anchor, tr.selection.head].some(p => p >= start && p < end)) {
            if (folded === previous.folded) folded = new Set(folded)
            folded.delete(pos)
          }
        }
      }
      return folded === previous.folded ? previous : renderFolds(tr.doc, sections, folded)
    },
  },
  props: {
    decorations(state) { return headingFoldsKey.getState(state)!.decorations },
    handleKeyDown(view, event) {
      return !event.isComposing && (event.key === 'Backspace' || event.key === 'Delete') &&
        revealBeforeDelete(view, event.key === 'Backspace')
    },
    handleDOMEvents: {
      beforeinput(view, event) {
        if (event.isComposing || !/^delete.*(Backward|Forward)$/.test(event.inputType) ||
            !revealBeforeDelete(view, event.inputType.endsWith('Backward'))) return false
        event.preventDefault()
        return true
      },
    },
  },
})
