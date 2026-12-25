import { imageURL, linkURL, savedImage } from './urls.ts'
import { Schema } from 'prosemirror-model'
import type { Node } from 'prosemirror-model'
import { tableNodes } from 'prosemirror-tables'

const highlightColors = ['yellow', 'green', 'blue', 'pink', 'purple'] as const
export type HighlightColor = typeof highlightColors[number]
function isHighlightColor(value: unknown): value is HighlightColor {
  return highlightColors.some(color => color === value)
}

const alignment = { default: 'left', validate: (value: unknown) => {
  if (value !== 'left' && value !== 'center') throw new RangeError('Unknown block alignment')
} }
const readAlignment = (dom: HTMLElement) => dom.dataset.align === 'center' ? 'center' : 'left'
const alignmentDOM = (node: Node) => ({ 'data-align': node.attrs.align === 'center' ? 'center' : null })

function isListIndent(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

const tagWord = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/u.source
export const tagBody = `${tagWord}(?:[-_]${tagWord})*`
const wholeTag = new RegExp(`^#${tagBody}$`, 'u')

export const schema = new Schema({
  nodes: {
    doc: { content: 'title block*' },
    paragraph: {
      attrs: { align: alignment },
      content: 'inline*',
      group: 'block',
      parseDOM: [{ tag: 'p', getAttrs: dom => ({ align: readAlignment(dom) }) }],
      toDOM: node => ['p', alignmentDOM(node), 0],
    },
    title: {
      content: '(text | math_inline)*',
      marks: 'code',
      defining: true,
      isolating: true,
      parseDOM: [{ tag: 'h1.note-heading' }],
      toDOM: () => ['h1', { class: 'note-heading' }, 0],
    },
    heading: {
      attrs: { level: { default: 1 }, align: alignment },
      content: '(text | math_inline | link | tag | hard_break)*',
      group: 'block',
      defining: true,
      parseDOM: [
        { tag: 'h1', getAttrs: dom => ({ level: 1, align: readAlignment(dom) }) },
        { tag: 'h2', getAttrs: dom => ({ level: 2, align: readAlignment(dom) }) },
      ],
      toDOM: node => [node.attrs.level === 1 ? 'h1' : 'h2', alignmentDOM(node), 0],
    },
    ordered_list: {
      content: 'list_item+', group: 'block',
      attrs: { order: { default: 1, validate: 'number' } },
      parseDOM: [{ tag: 'ol', getAttrs: dom => {
        const order = Number(dom.getAttribute('start') ?? 1)
        return { order: Number.isSafeInteger(order) ? order : 1 }
      } }],
      toDOM: node => ['ol', node.attrs.order === 1 ? {} : { start: node.attrs.order }, 0],
    },
    bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
    list_item: {
      content: 'inline*', defining: true,
      attrs: {
        indent: { default: 0, validate(value: unknown) {
          if (!isListIndent(value)) throw new RangeError('Invalid list indent')
        } },
        orderStart: { default: null, validate(value: unknown) {
          if (value !== null && !Number.isSafeInteger(value)) throw new RangeError('Invalid list start')
        } },
      },
      parseDOM: [{ tag: 'li', getAttrs(dom) {
        const indent = Number(dom.dataset.indent)
        const start = Number(dom.dataset.orderStart)
        return { indent: isListIndent(indent) ? indent : 0, orderStart: Number.isSafeInteger(start) ? start : null }
      } }],
      toDOM(node) {
        const { indent, orderStart } = node.attrs
        return ['li', {
          'data-indent': indent || null,
          style: indent ? `margin-inline-start: ${indent * 1.6}em` : null,
          'data-order-start': orderStart,
        }, 0]
      },
    },
    code_block: {
      content: 'text*', group: 'block', marks: '', code: true, defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', ['code', 0]],
    },
    tag: {
      inline: true, group: 'inline',
      attrs: { label: { validate(value: unknown) {
        if (typeof value !== 'string' || !wholeTag.test(value)) throw new RangeError('Invalid tag')
      } } },
      leafText: node => node.attrs.label,
      parseDOM: [{ tag: 'span[data-note-tag]', getAttrs: dom => {
        const label = dom.textContent ?? ''
        return wholeTag.test(label) ? { label } : false
      } }],
      toDOM: node => ['span', { 'data-note-tag': '', class: 'note-tag', contenteditable: 'false' }, node.attrs.label],
    },
    link: {
      inline: true, group: 'inline',
      attrs: {
        href: { validate(value: unknown) {
          if (typeof value !== 'string' || !linkURL(value)) throw new RangeError('Invalid link URL')
        } },
        label: { validate: 'string' },
        title: { default: null, validate: 'string|null' },
      },
      leafText: node => node.attrs.label,
      parseDOM: [{ tag: 'a[href]', getAttrs: dom => {
        const href = linkURL(dom.getAttribute('href') ?? '')
        return href ? { href, label: dom.textContent || href, title: dom.getAttribute('title') } : false
      } }],
      toDOM: node => ['a', { href: node.attrs.href, title: node.attrs.title, target: '_blank',
        rel: 'noopener noreferrer', contenteditable: 'false' }, node.attrs.label],
    },
    math_inline: {
      inline: true, group: 'inline', content: 'text*', marks: '',
      code: true,
      parseDOM: [{ tag: 'span[data-math]', preserveWhitespace: 'full' }],
      toDOM: () => ['span', { 'data-math': 'inline' }, 0],
    },
    math_block: {
      group: 'block', content: 'text*', marks: '', code: true, defining: true,
      parseDOM: [{ tag: 'div[data-math]', preserveWhitespace: 'full' }],
      toDOM: () => ['div', { 'data-math': 'block' }, 0],
    },
    ...tableNodes({ tableGroup: 'block', cellContent: 'inline*', cellAttributes: {} }),
    image: {
      group: 'block', draggable: true,
      attrs: {
        src: { validate: (value: unknown) => { if (typeof value !== 'string' || !(imageURL(value) || savedImage.test(value))) throw new RangeError('Invalid image URL') } },
        alt: { default: '', validate: 'string' },
        title: { default: null, validate: 'string|null' },
        align: alignment,
        previewSize: { default: 'large', validate(value: unknown) {
          if (value !== 'small' && value !== 'large') throw new RangeError('Invalid image preview size')
        } },
      },
      parseDOM: [{ tag: 'img[src]', getAttrs: dom => {
        const src = imageURL(dom.getAttribute('src') ?? '')
        return src ? { src, alt: dom.getAttribute('alt') ?? '', title: dom.getAttribute('title'), align: readAlignment(dom),
          previewSize: dom.dataset.previewSize === 'small' ? 'small' : 'large' } : false
      } }],
      toDOM: node => ['img', { src: node.attrs.src, alt: node.attrs.alt, title: node.attrs.title, ...alignmentDOM(node),
        'data-preview-size': node.attrs.previewSize === 'small' ? 'small' : null }],
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      linebreakReplacement: true,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
  },
  marks: {
    code: {
      code: true, excludes: '_',
      parseDOM: [{ tag: 'code' }],
      toDOM: () => ['code', 0],
    },
    highlight: {
      attrs: { color: { default: 'yellow', validate(value: unknown) {
        if (!isHighlightColor(value)) throw new RangeError('Unknown highlight color')
      } } },
      parseDOM: [{ tag: 'mark', getAttrs: (dom) => ({
        color: isHighlightColor(dom.dataset.color) ? dom.dataset.color : 'yellow',
      }) }],
      toDOM: (mark) => ['mark', { 'data-color': mark.attrs.color }, 0],
    },
    strong: {
      parseDOM: [
        { tag: 'strong' },
        { tag: 'b', getAttrs: (node) => node.style.fontWeight !== 'normal' && null },
        { style: 'font-weight=bold' },
        { style: 'font-weight', getAttrs: (value) => /^(?:[6-9]\d{2})$/.test(value) && null },
      ],
      toDOM: () => ['strong', 0],
    },
    em: {
      parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }],
      toDOM: () => ['em', 0],
    },
  },
})

