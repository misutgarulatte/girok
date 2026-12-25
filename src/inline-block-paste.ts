import { DOMParser, Fragment, Slice } from 'prosemirror-model'
import type { Node, ResolvedPos } from 'prosemirror-model'
import { NodeSelection, Plugin } from 'prosemirror-state'
import { CellSelection, handlePaste as pasteCells, isInTable } from 'prosemirror-tables'
import { dropTarget, insertBlocks } from './block-insertion.ts'
import { schema } from './schema.ts'

// External clipboard HTML can wrap list text in paragraphs and nest lists.
const listBlocks = 'ul, ol, img, table, pre, h1, h2, div[data-math]'

function flattenListHTML(list: Element): DocumentFragment {
  const doc = list.ownerDocument
  const output = doc.createDocumentFragment()
  let run: Element | null = null
  function appendBlock(block: Element) {
    output.append(block)
    run = null
  }
  const hasContent = (node: Element) => node.firstElementChild || node.textContent?.trim()
  function appendList(source: Element, inheritedIndent: number) {
    // The schema ignores invalid list numbers and indents.
    const start = Number(source.getAttribute('start') ?? 1)
    const items = Array.from(source.children).filter(item => item.matches('li'))
    for (const [index, item] of items.entries()) {
      const first = item.cloneNode(false) as Element
      const indent = inheritedIndent + Number(item.getAttribute('data-indent'))
      if (indent) first.setAttribute('data-indent', String(indent))
      if (run?.tagName !== source.tagName) {
        run = source.cloneNode(false) as Element
        run.removeAttribute('data-pm-slice')
        if (run.matches('ol')) run.setAttribute('start', String(start + index))
        output.append(run)
      } else if (!index && inheritedIndent && source.matches('ol') && start !== 1) {
        first.setAttribute('data-order-start', String(start))
      }
      run.append(first)
      let inline = first
      let paragraphEnded = false
      function append(child: ChildNode) {
        if (child instanceof Element && child.matches('p, div:not([data-math])')) {
          if (paragraphEnded || hasContent(inline)) inline.append(doc.createElement('br'))
          paragraphEnded = false
          const paragraph = inline
          Array.from(child.childNodes).forEach(append)
          paragraphEnded = inline === paragraph
        } else if (child instanceof Element && child.matches(listBlocks)) {
          if (inline !== first && hasContent(inline)) appendBlock(inline)
          if (child.matches('ul, ol')) appendList(child, indent + 1)
          else appendBlock(child)
          inline = doc.createElement('p')
          paragraphEnded = false
        } else if (child.nodeType !== child.TEXT_NODE || !/^\s*\n\s*$/.test(child.textContent ?? '')) {
          if (paragraphEnded) inline.append(doc.createElement('br'))
          paragraphEnded = false
          inline.append(child)
        }
      }
      Array.from(item.childNodes).forEach(append)
      if (inline !== first && hasContent(inline)) appendBlock(inline)
    }
  }
  appendList(list, 0)
  return output
}

function normalizeListHTML(html: string) {
  if (!/<li[\s>]/i.test(html)) return html
  const template = document.createElement('template')
  template.innerHTML = html
  let changed = false
  for (const list of template.content.querySelectorAll('ul, ol')) {
    if (list.closest('li') || !template.content.contains(list) ||
        !list.querySelector('li > :is(p, div, ' + listBlocks + ')')) continue
    list.replaceWith(flattenListHTML(list))
    changed = true
  }
  const first = template.content.firstElementChild
  if (first?.matches('ul, ol') && !template.content.querySelector('[data-pm-slice]')) {
    // Preserve a complete pasted list when the cursor is in a paragraph.
    first.setAttribute('data-pm-slice', '0 0 []')
    changed = true
  }
  return changed ? template.innerHTML : html
}

// Ordinary paragraphs stay inside a cell or list item, separated by line breaks.
function inlineContent(content: Fragment): Fragment {
  const nodes: Node[] = []
  let previousBlock = false
  content.forEach(node => {
    if (node.type === schema.nodes.image) return
    if (!node.isInline) {
      if (nodes.length || previousBlock) nodes.push(schema.nodes.hard_break.create())
      nodes.push(...inlineContent(node.content).content)
      previousBlock = true
    } else if (node.isText) {
      const lines = node.text!.split(/\r\n?|\n/)
      lines.forEach((line, index) => {
        if (index) nodes.push(schema.nodes.hard_break.create())
        if (line) nodes.push(schema.text(line, node.marks))
      })
      previousBlock = false
    } else {
      nodes.push(node)
      previousBlock = false
    }
  })
  return Fragment.from(nodes)
}

// A copied text range can carry open list or table wrappers solely as context.
function bodyBlocks(slice: Slice, internal: boolean) {
  const content = slice.content
  if (internal) {
    let inner = content
    for (let depth = Math.min(slice.openStart, slice.openEnd); depth && inner.childCount === 1; depth--) {
      if (inner.firstChild!.isTextblock) return null
      inner = inner.firstChild!.content
    }
  }
  const { paragraph, table, table_row } = schema.nodes
  const closedBlocks = internal && !slice.openStart && !slice.openEnd
  if (!content.content.some(node => node.isBlock && (closedBlocks || node.type !== paragraph))) return null
  if (content.content.every(node => node.type === table_row)) {
    return Fragment.from(table.create(null, content))
  }
  // Mixed HTML can contain bare inline text alongside block elements.
  const blocks: Node[] = []
  let inline: Node[] = []
  for (const node of content.content) {
    if (node.isInline) { inline.push(node); continue }
    if (inline.length) { blocks.push(paragraph.create(null, inline)); inline = [] }
    if (node.type.isInGroup('block')) blocks.push(node)
    else if (node.type === schema.nodes.title || node.type === schema.nodes.list_item) {
      blocks.push(paragraph.create(null, node.content))
    } else return null
  }
  if (inline.length) blocks.push(paragraph.create(null, inline))
  return Fragment.from(blocks)
}

// ProseMirror uses the text flavor of rich clipboard data when editing source.
function transferredBlocks(slice: Slice, data: DataTransfer | null, target: ResolvedPos, dragging = false) {
  const html = data?.getData?.('text/html') ?? ''
  const internal = dragging || html.includes('data-pm-slice')
  if (target.parent.type.spec.code && slice.content.firstChild?.isText && html) {
    const template = document.createElement('template')
    template.innerHTML = normalizeListHTML(html)
    const marker = template.content.querySelector('[data-pm-slice]')?.getAttribute('data-pm-slice')
    const parsed = DOMParser.fromSchema(schema).parseSlice(template.content)
    // Text copied from within a source block includes the block as an open wrapper.
    return bodyBlocks(parsed, Boolean(internal && marker && !marker.startsWith('0 0 ')))
  }
  return bodyBlocks(slice, internal)
}

export const inlineBlockPaste = new Plugin({
  props: {
    transformPastedHTML: html => normalizeListHTML(html),
    handlePaste(view, event, slice) {
      const { state } = view
      const role = slice.content.firstChild?.type.spec.tableRole
      if (state.selection instanceof CellSelection && role && slice.content.content.every(node =>
        node.type.spec.tableRole === role)) return false
      const blocks = transferredBlocks(slice, event.clipboardData, state.selection.$from)
      if (blocks) {
        view.dispatch(insertBlocks(state.tr, blocks, state.selection.$from).setMeta('paste', true).setMeta('uiEvent', 'paste'))
        return true
      }
      if (!slice.size && isInTable(state) && Array.from(event.clipboardData?.files ?? []).some(file => file.type.startsWith('image/'))) return true
      if (!slice.size || state.selection.$from.parent.type.spec.code ||
          (!isInTable(state) && state.selection.$from.parent.type !== schema.nodes.list_item)) return false
      const inline = new Slice(inlineContent(slice.content), 0, 0)
      if (state.selection instanceof CellSelection) return pasteCells(view, event, inline)
      view.dispatch(state.tr.replaceSelection(inline).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView())
      return true
    },
    handleDrop(view, event, slice, moved) {
      if (!slice.size) return false
      const target = dropTarget(view, event)
      if (!target) return false
      const blocks = transferredBlocks(slice, event.dataTransfer, target.$from, !!view.dragging)
      if (!blocks) return false
      const tr = view.state.tr
      if (moved) {
        // A draggable image can start a move without first becoming the selection.
        const dragging = view.dragging
        const source = dragging && 'node' in dragging && dragging.node instanceof NodeSelection
          ? dragging.node : view.state.selection
        if (target.from >= source.from && target.from <= source.to) return true
        source.replace(tr)
      }
      const pos = tr.doc.resolve(tr.mapping.map(target.from))
      view.dispatch(insertBlocks(tr, blocks, pos).setMeta('uiEvent', 'drop'))
      view.focus()
      return true
    },
  },
})
