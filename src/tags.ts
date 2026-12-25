import type { Node } from 'prosemirror-model'
import { isHistoryTransaction } from 'prosemirror-history'
import { schema, tagBody } from './schema.ts'
import { Plugin, TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'

export interface Tag { from: number; to: number; text: string }
const draftPattern = new RegExp(String.raw`(^|[^\p{L}\p{M}\p{N}_#])(#(?:${tagBody}[-_]?)?)`, 'gu')
export const tagKey = (text: string) => text.normalize('NFC').toLowerCase()

// Share one scan of each immutable document between the sidebar and completion menu.
const cache = new WeakMap<Node, { drafts: Tag[]; committed: Tag[]; literal: { pos: number; node: Node }[] }>()
function scan(doc: Node) {
  const cached = cache.get(doc)
  if (cached) return cached
  const committed: Tag[] = []
  const drafts: Tag[] = []
  const literal: { pos: number; node: Node }[] = []
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return
    if (!block.type.contentMatch.matchType(schema.nodes.tag)) return false
    let text = ''
    block.forEach((node, offset) => {
      const excluded = node.marks.some(mark => mark.type === schema.marks.code)
      if (node.type === schema.nodes.tag) {
        const from = pos + 1 + offset
        if (excluded) literal.push({ pos: from, node })
        else committed.push({ from, to: from + node.nodeSize, text: node.textContent })
      }
      text += node.isText && !excluded ? node.text : ' '.repeat(node.nodeSize)
    })
    text = text.replace(/(?:https?:\/\/|mailto:|www\.)[^\s<>]+/gi, url => ' '.repeat(url.length))
    for (const match of text.matchAll(draftPattern)) {
      const from = pos + 1 + match.index + match[1].length
      drafts.push({ from, to: from + match[2].length, text: match[2] })
    }
    return false
  })
  const result = { drafts, committed, literal }
  cache.set(doc, result)
  return result
}

export function tagsIn(doc: Node) { return scan(doc).committed }

// Work backwards so wrapping one token leaves all earlier positions valid.
export function finishTags(tr: Transaction, keepCaretDraft = false) {
  for (const { pos, node } of scan(tr.doc).literal.slice().reverse()) {
    tr.replaceWith(pos, pos + node.nodeSize, schema.text(node.textContent, node.marks))
  }
  const caret = keepCaretDraft && tr.selection.empty ? tr.selection.head : -1
  for (const token of scan(tr.doc).drafts.slice().reverse()) {
    if (caret > token.from && caret <= token.to) continue
    const end = token.to - Number(/[-_]$/.test(token.text))
    if (end <= token.from + 1) continue
    const tag = schema.nodes.tag.create({ label: token.text.slice(0, end - token.from) })
    tr.replaceWith(token.from, end, tag)
  }
  return tr
}

export function tagNames(tags: Tag[]): string[] {
  const unique = new Map<string, string>()
  for (const { text } of tags) {
    if (!unique.has(tagKey(text))) unique.set(tagKey(text), text)
  }
  return [...unique.values()]
}

export function tagCompletion(state: EditorState, otherTags: Iterable<string>) {
  const selection = state.selection
  if (!(selection instanceof TextSelection) || !selection.empty ||
      schema.marks.code.isInSet(state.storedMarks ?? selection.$from.marks())) return null
  const token = scan(state.doc).drafts.find(tag => tag.to === selection.head)
  if (!token) return null
  const query = tagKey(token.text)
  const names = new Map<string, string>()
  for (const name of [...otherTags, ...tagNames(tagsIn(state.doc))]) {
    const normalized = tagKey(name)
    if (normalized === query) return null
    let i = 0
    for (const letter of normalized) {
      if (query.startsWith(letter, i)) i += letter.length
    }
    if (i === query.length) names.set(normalized, name)
  }
  const matches = [...names.values()].sort((a, b) =>
    Number(tagKey(b).startsWith(query)) - Number(tagKey(a).startsWith(query)) || a.localeCompare(b))
  return matches.length ? { token, matches } : null
}

export function tagSuggestions(otherTags: () => Iterable<string>) {
  let dismissed: EditorState | undefined
  const completion = (view: EditorView) => view.state === dismissed || view.composing
    ? null : tagCompletion(view.state, otherTags())

  function accept(view: EditorView, token: Tag, name: string) {
    const prefix = name.startsWith(token.text)
    const tr = view.state.tr.insertText(prefix ? name.slice(token.text.length) : name,
      prefix ? token.to : token.from, token.to)
    view.dispatch(finishTags(tr).scrollIntoView())
  }

  return new Plugin({
    appendTransaction(transactions, old, state) {
      if (transactions.some(isHistoryTransaction) ||
          (old.doc === state.doc && old.selection.eq(state.selection))) return null
      const tr = finishTags(state.tr, true)
      return tr.docChanged ? tr : null
    },
    props: {
      handleKeyDown(view, event) {
        if (event.isComposing || event.keyCode === 229 || view.composing) return false
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
        if (!['Enter', 'Tab', 'Escape'].includes(event.key)) return false
        const result = completion(view)
        if (!result) return false
        if (event.key === 'Enter' && result.matches.length === 1) {
          accept(view, result.token, result.matches[0])
          return true
        }
        dismissed = view.state
        view.updateState(view.state)
        return event.key === 'Escape'
      },
    },
    view(view) {
      const menu = document.createElement('div')
      menu.className = 'tag-suggestions'
      menu.setAttribute('aria-label', 'Tag suggestions')
      menu.setAttribute('role', 'listbox')
      document.body.append(menu)
      function update() {
        const result = view.hasFocus() ? completion(view) : null
        menu.hidden = !result
        if (!result) return
        menu.replaceChildren(...result.matches.map(name => {
          const option = document.createElement('div')
          option.textContent = name
          option.setAttribute('role', 'option')
          option.setAttribute('aria-selected', String(result.matches.length === 1))
          option.onmousedown = event => {
            event.preventDefault()
            accept(view, result.token, name)
          }
          return option
        }))
        const rect = view.coordsAtPos(result.token.to)
        menu.style.left = Math.max(0, Math.min(rect.left, innerWidth - menu.offsetWidth)) + 'px'
        // The note ends above the keyboard, which can cover the rest of the page.
        const note = view.dom.closest('.note')!.getBoundingClientRect()
        const above = rect.top - Math.max(0, note.top)
        const below = Math.min(innerHeight, note.bottom) - rect.bottom
        menu.style.maxHeight = ''
        const under = menu.offsetHeight <= below || below >= above
        menu.style.maxHeight = `min(35vh, ${Math.max(0, under ? below : above)}px)`
        menu.style.top = (under ? rect.bottom : rect.top - menu.offsetHeight) + 'px'
      }
      const hide = () => { menu.hidden = true }
      view.dom.addEventListener('focus', update)
      view.dom.addEventListener('blur', hide)
      window.addEventListener('resize', update)
      const onScroll = (event: Event) => { if (!menu.contains(event.target as globalThis.Node)) update() }
      document.addEventListener('scroll', onScroll, true)
      update()
      return { update, destroy() {
        view.dom.removeEventListener('focus', update)
        view.dom.removeEventListener('blur', hide)
        window.removeEventListener('resize', update)
        document.removeEventListener('scroll', onScroll, true)
        menu.remove()
      } }
    },
  })
}
