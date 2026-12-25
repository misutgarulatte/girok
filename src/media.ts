import { Fragment, Slice } from 'prosemirror-model'
import type { Node } from 'prosemirror-model'
import { NodeSelection, Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import type { Command, EditorState, Selection, SelectionBookmark } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { InputRule } from 'prosemirror-inputrules'
import { dropTarget, insertBlocks } from './block-insertion.ts'
import { schema } from './schema.ts'
import { imageURL, linkURL } from './urls.ts'

const mediaKey = new PluginKey<Map<symbol, SelectionBookmark>>('media')
function remember(view: EditorView, selection = view.state.selection) {
  const id = Symbol()
  view.dispatch(view.state.tr.setMeta(mediaKey, { id, bookmark: selection.getBookmark() }))
  return () => {
    if (view.isDestroyed) return null
    const bookmark = mediaKey.getState(view.state)?.get(id)
    view.dispatch(view.state.tr.setMeta(mediaKey, { id }))
    return bookmark?.resolve(view.state.doc) ?? null
  }
}

type LinkTarget = { from: number; to: number; href: string; node?: Node }

function linkAtSelection(state: EditorState): LinkTarget | null {
  const { $from, $to, empty } = state.selection
  if (!$from.sameParent($to) || $from.textOffset || $to.textOffset) return null
  const next = $from.nodeAfter
  if (next?.type === schema.nodes.link && (empty || $to.pos === $from.pos + next.nodeSize)) {
    return { from: $from.pos, to: $from.pos + next.nodeSize, href: next.attrs.href, node: next }
  }
  const previous = $from.nodeBefore
  if (empty && previous?.type === schema.nodes.link) {
    return { from: $from.pos - previous.nodeSize, to: $from.pos, href: previous.attrs.href, node: previous }
  }
  return null
}

function plainURL(state: EditorState): LinkTarget | null {
  const { $from, $to } = state.selection
  if (!$from.sameParent($to)) return null
  let target: LinkTarget | null = null
  $from.parent.forEach((node, offset) => {
    if (!node.isText || schema.marks.code.isInSet(node.marks)) return
    for (const match of node.text!.matchAll(urlPattern)) {
      const text = trimURL(match[0])
      const from = $from.start() + offset + match.index
      const to = from + text.length
      if (from > $from.pos || to < $to.pos) continue
      const href = linkURL(text)
      if (href) target = { from, to, href }
    }
  })
  return target
}

function canSetLink(state: EditorState) {
  const { $from, $to, empty } = state.selection
  if (!$from.sameParent($to) || !$from.parent.canReplaceWith($from.index(), $to.indexAfter(), schema.nodes.link)) return false
  const code = schema.marks.code
  return empty ? !code.isInSet(state.storedMarks ?? $from.marks()) :
    !state.doc.rangeHasMark($from.pos, $to.pos, code)
}

export function setLink(href: string, text?: string): Command {
  return (state, dispatch) => {
    const url = linkURL(href)
    if (!url || !canSetLink(state)) return false
    const target = linkAtSelection(state) ?? plainURL(state)
    const { from, to } = target ?? state.selection
    if (dispatch) {
      const label = text === undefined ? state.doc.textBetween(from, to, ' ') || url : text.trim() ? text : url
      const marks = target?.node?.marks ?? state.doc.resolve(from).marksAcross(state.doc.resolve(to)) ?? []
      const link = schema.nodes.link.create({ href: url, label, title: target?.node?.attrs.title }, null, marks)
      const tr = state.tr.replaceWith(from, to, link)
      dispatch(tr.setSelection(TextSelection.create(tr.doc, from + link.nodeSize)).scrollIntoView())
    }
    return true
  }
}

export const removeLink: Command = (state, dispatch) => {
  const target = linkAtSelection(state)
  if (!target?.node) return false
  if (dispatch) {
    const { from, to, node } = target
    dispatch(state.tr.replaceWith(from, to, schema.text(node.attrs.label, node.marks)))
  }
  return true
}

function openURL(href: string) {
  window.open(href, '_blank', 'noopener,noreferrer')
}

export const openLink: Command = (state, dispatch) => {
  const target = linkAtSelection(state)
  if (!target) return false
  if (dispatch) openURL(target.href)
  return true
}

export const selectedImage = (selection: Selection | null) =>
  selection instanceof NodeSelection && selection.node.type === schema.nodes.image ? selection.node : null

export function insertImage(src: string, alt?: string, previewSize: 'large' | 'small' = 'large'): Command {
  return (state, dispatch) => {
    const url = imageURL(src)
    if (!url) return false
    if (dispatch) {
      const sel = state.selection
      const image = selectedImage(sel)
      if (image) {
        const attrs = { ...image.attrs, src: url, alt: alt ?? image.attrs.alt, previewSize }
        if (image.hasMarkup(image.type, attrs, image.marks)) return true
        const tr = state.tr.setNodeMarkup(sel.from, undefined, attrs)
        dispatch(tr.setSelection(NodeSelection.create(tr.doc, sel.from)).scrollIntoView())
      } else dispatch(insertBlocks(state.tr, Fragment.from(schema.nodes.image.create({ src: url, alt: alt ?? '', previewSize })), sel.$from))
    }
    return true
  }
}

function urlDialog(kind: 'link' | 'image'): Command {
  return (state, dispatch, view) => {
    if (kind === 'link' && !canSetLink(state)) return false
    if (!dispatch) return true
    if (!view) return false
    const target = kind === 'link' ? linkAtSelection(state) ?? plainURL(state) : null
    const range = target ?? state.selection
    const image = kind === 'image' ? selectedImage(state.selection) : null
    const embedded = image?.attrs.src.startsWith('data:')
    const title = kind === 'link' ? (target ? 'Edit Link' : 'Add Link') : (image ? 'Edit Image' : 'Add Image')
    const dialog = document.createElement('dialog')
    dialog.className = 'media-dialog'
    dialog.setAttribute('aria-label', title)
    dialog.innerHTML = `<form>
      <h2>${title}</h2>
      <label>${kind === 'link' ? 'Link To' : 'Image URL'}<input type="text" name="url"
        ${embedded ? 'placeholder="Embedded image"' : 'placeholder="https://…" required'}></label>
      ${kind === 'link' ? '<label>Name<input type="text" name="text" placeholder="Optional"></label>' : `<fieldset>
        <legend>View As</legend>
        <label><input type="radio" name="previewSize" value="small">Small</label>
        <label><input type="radio" name="previewSize" value="large" checked>Large</label>
      </fieldset>`}
      <footer>
        ${target?.node ? '<button type="button" name="remove">Remove</button>' : ''}
        <button type="button" name="cancel">Cancel</button>
        <button>OK</button>
      </footer>
    </form>`
    const form = dialog.querySelector('form')!
    const input = form.querySelector<HTMLInputElement>('[name=url]')!
    const text = form.querySelector<HTMLInputElement>('[name=text]')
    input.value = target?.href ?? (embedded ? '' : image?.attrs.src ?? '')
    if (text) {
      text.value = state.doc.textBetween(range.from, range.to)
      if (target && linkURL(text.value) === linkURL(target.href)) text.value = ''
    }
    if (image) form.querySelector<HTMLInputElement>(`[value=${image.attrs.previewSize}]`)!.checked = true
    const initialText = text?.value
    form.querySelector<HTMLButtonElement>('[name=cancel]')!.onclick = () => dialog.close()
    const remove = form.querySelector<HTMLButtonElement>('[name=remove]')
    if (remove) remove.onclick = () => { apply(removeLink); dialog.close() }
    const restore = remember(view)
    let restored = false
    function apply(command: Command) {
      const selection = restore()
      restored = true
      if (!selection) return
      view!.dispatch(view!.state.tr.setSelection(selection))
      command(view!.state, view!.dispatch, view)
    }
    input.oninput = () => input.setCustomValidity('')
    form.onsubmit = event => {
      event.preventDefault()
      const value = input.value.trim()
      const bareDomain = /^[\p{L}\d-]+(?:\.[\p{L}\d-]+)+(?::\d+)?(?:[/?#]|$)/u
      const url = kind === 'link' ? linkURL(bareDomain.test(value) ? 'https://' + value : value)
        : imageURL(value || (embedded ? image!.attrs.src : ''))
      if (!url) {
        input.setCustomValidity('Enter a valid HTTP or HTTPS URL' + (kind === 'link' ? ' or mailto address.' : '.'))
        input.reportValidity()
        return
      }
      const useNewURLAsName = text?.value === '' && target && url !== target.href
      const editedText = text?.value !== initialText || useNewURLAsName ? text?.value : undefined
      apply(kind === 'link' ? setLink(url, editedText) : insertImage(url, undefined, new FormData(form).get('previewSize') === 'small' ? 'small' : 'large'))
      dialog.close()
    }
    dialog.onclose = () => {
      if (!restored) restore()
      dialog.remove()
      if (!view.isDestroyed) view.focus()
    }
    document.body.append(dialog)
    dialog.showModal()
    input.focus()
    input.select()
    return true
  }
}
export const editLink = urlDialog('link')
export const insertImageDialog = urlDialog('image')

const urlPattern = /(?:https?:\/\/|mailto:)[^\s<>]+/gi
function trimURL(text: string) {
  let result = text.replace(/[.,!?;:]+$/, '')
  while (result.endsWith(')') && (result.match(/\)/g)?.length ?? 0) > (result.match(/\(/g)?.length ?? 0)) result = result.slice(0, -1)
  return result
}
export const linkInputRule = new InputRule(new RegExp(`(${urlPattern.source})\\s$`, 'i'), (state, match, start, end) => {
  const text = trimURL(match[1]!)
  const href = linkURL(text)
  const { $from } = state.selection
  const marks = state.storedMarks ?? $from.marks()
  if (!href || !$from.parent.canReplaceWith($from.index(), $from.indexAfter(), schema.nodes.link) ||
      schema.marks.code.isInSet(marks)) return null
  // Input rules see inline objects as text or placeholders. Only replace actual URL text.
  if (!state.doc.slice(start, end).content.content.every(node => node.isText)) return null
  const link = schema.nodes.link.create({ href, label: text }, null, marks)
  const suffix = match[0].slice(text.length)
  const tr = state.tr.replaceWith(start, end, [link, schema.text(suffix, marks)])
  return tr.setSelection(TextSelection.create(tr.doc, start + link.nodeSize + suffix.length))
})

function linkify(content: Fragment, allowLinks: boolean): Fragment {
  const nodes: Node[] = []
  content.forEach(node => {
    if (allowLinks && node.isText && !schema.marks.code.isInSet(node.marks)) {
      let offset = 0
      for (const match of node.text!.matchAll(urlPattern)) {
        const text = trimURL(match[0])
        const href = linkURL(text)
        if (!href) continue
        if (match.index > offset) nodes.push(node.cut(offset, match.index))
        nodes.push(schema.nodes.link.create({ href, label: text }, null, node.marks))
        offset = match.index + text.length
      }
      if (offset < node.nodeSize) nodes.push(node.cut(offset))
    } else if (!allowLinks && node.type === schema.nodes.link) {
      nodes.push(schema.text(node.attrs.label, node.marks))
    } else if (!node.isLeaf && !node.type.spec.code) {
      const allowsInlineLink = Boolean(node.type.contentMatch.matchType(schema.nodes.link))
      nodes.push(node.copy(linkify(node.content, allowsInlineLink)))
    } else nodes.push(node)
  })
  return Fragment.from(nodes)
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
const maxPhotoSide = 2048
const smallFile = 500_000

// Camera photos run to many megabytes, and every edit to a note uploads all of it.
async function readPhoto(file: File): Promise<string> {
  if (file.type === 'image/gif' || (savableImage.test(file.type) && file.size <= smallFile)) return readImage(file)
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const scale = Math.min(1, maxPhotoSide / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')!
    // JPEG has no transparency and would turn it black.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

export function insertPhotos(view: EditorView, files: File[]) {
  // Safari can read formats such as HEIC that a note can't store, and converts them on the way in.
  insertFiles(view, files, view.state.selection, readPhoto)
}

export function replacePhoto(view: EditorView, file: File) {
  whenRead(view, view.state.selection, readPhoto(file), (src, target) => {
    const image = selectedImage(target)
    if (!image) return
    view.dispatch(view.state.tr.setSelection(target))
    insertImage(src, file.name, image.attrs.previewSize)(view.state, view.dispatch)
  })
}

let reads = 0
export const readingFiles = () => reads > 0

// The note can change while a file is being read, so this also finds the selection's place again.
function whenRead<T>(view: EditorView, selection: Selection, reading: Promise<T>, use: (value: T, target: Selection) => void) {
  const restore = remember(view, selection)
  reads++
  reading.then(value => {
    const target = restore()
    if (target) use(value, target)
  }).catch(() => {
    restore()
    if (view.isDestroyed) return
    const status = document.createElement('p')
    status.role = 'alert'
    status.textContent = 'The image could not be read. Try inserting it again.'
    view.dom.after(status)
  }).finally(() => { reads-- })
}

const savableImage = /^image\/(png|jpeg|gif|webp|avif|bmp)$/
function pasteFiles(view: EditorView, files: File[], selection = view.state.selection) {
  return insertFiles(view, files.filter(file => savableImage.test(file.type)), selection, readImage)
}

function insertFiles(view: EditorView, images: File[], selection: Selection, read: (file: File) => Promise<string>) {
  if (!images.length) return false
  const reading = Promise.all(images.map(async file => schema.nodes.image.create({ src: await read(file), alt: file.name })))
  whenRead(view, selection, reading, (nodes, target) => {
    view.dispatch(insertBlocks(view.state.tr, Fragment.from(nodes), target.$from))
  })
  return true
}

function showImageSizeMenu(view: EditorView, image: HTMLImageElement, x: number, y: number) {
  const menu = document.createElement('dialog')
  menu.className = 'image-size-menu'
  menu.setAttribute('aria-label', 'View image as')
  menu.innerHTML = '<strong>View As</strong>'
  for (const size of ['small', 'large'] as const) {
    const button = document.createElement('button')
    const current = (image.dataset.previewSize ?? 'large') === size
    button.textContent = size === 'small' ? 'Small' : 'Large'
    button.setAttribute('aria-pressed', String(current))
    button.autofocus = current
    button.onclick = () => {
      if (!current) view.dispatch(view.state.tr.setNodeAttribute(view.posAtDOM(image, 0), 'previewSize', size))
      menu.close()
    }
    menu.append(button)
  }
  menu.onclick = event => {
    if (event.target !== menu) return
    const rect = menu.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) menu.close()
  }
  menu.onclose = () => { menu.remove(); if (!view.isDestroyed) view.focus() }
  document.body.append(menu)
  menu.showModal()
  menu.style.left = Math.max(0, Math.min(x, document.documentElement.clientWidth - menu.offsetWidth)) + 'px'
  menu.style.top = Math.max(0, Math.min(y, document.documentElement.clientHeight - menu.offsetHeight)) + 'px'
}

// Without a ⌘ key, a tap opens a link while reading. While editing, it selects the link as a click does.
let tappedLink: Element | null = null
function touchLink(view: EditorView, event: PointerEvent) {
  tappedLink = event.pointerType === 'touch' && !view.hasFocus() ? (event.target as Element).closest('a[href]') : null
  return false
}

function clickMedia(view: EditorView, event: MouseEvent, edit: boolean) {
  if (event.button !== 0 || event.shiftKey || event.altKey) return false
  const target = (event.target as Element).closest('img, a[href]')
  if (!target) return false
  const { state } = view
  const pos = view.posAtDOM(target, 0)
  const node = state.doc.nodeAt(pos)
  if (node?.type === schema.nodes.link && (event.metaKey || event.ctrlKey || target === tappedLink)) {
    if (!edit) openURL(node.attrs.href)
    event.preventDefault()
    return true
  }
  if (node?.type !== schema.nodes.image && node?.type !== schema.nodes.link) return false
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)))
  event.preventDefault()
  view.focus()
  if (edit) {
    const command = target.tagName === 'IMG' ? insertImageDialog : editLink
    command(view.state, view.dispatch, view)
  }
  return true
}

export const mediaPlugin = new Plugin({
  key: mediaKey,
  state: {
    init: () => new Map<symbol, SelectionBookmark>(),
    apply(tr, bookmarks) {
      const next = new Map([...bookmarks].map(([id, bookmark]) => [id, bookmark.map(tr.mapping)]))
      const change = tr.getMeta(mediaKey)
      if (change?.bookmark) next.set(change.id, change.bookmark)
      else if (change) next.delete(change.id)
      return next
    },
  },
  props: {
    handleDOMEvents: {
      pointerdown: touchLink,
      mousedown(_, event) {
        if (!tappedLink?.contains(event.target as Element)) return false
        // Focusing the note would raise the keyboard behind the opened page.
        event.preventDefault()
        return true
      },
      click: (view, event) => clickMedia(view, event, false),
      dblclick: (view, event) => clickMedia(view, event, true),
      contextmenu(view, event) {
        if (event.shiftKey || !(event.target instanceof HTMLImageElement)) return false
        event.preventDefault()
        showImageSizeMenu(view, event.target, event.clientX, event.clientY)
        return true
      },
    },
    handleKeyDown(view, event) {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false
      const { selection } = view.state
      if (!selectedImage(selection)) return false
      const image = view.nodeDOM(selection.from) as HTMLImageElement
      const rect = image.getBoundingClientRect()
      showImageSizeMenu(view, image, rect.left, rect.top)
      return true
    },
    transformPasted(slice, view) {
      const parent = view.state.selection.$from.parent
      return new Slice(linkify(slice.content, Boolean(parent.type.contentMatch.matchType(schema.nodes.link))),
        slice.openStart, slice.openEnd)
    },
    handlePaste(view, event, slice) {
      if (slice.content.childCount > 1 && event.clipboardData?.getData?.('text/html')) return false
      return pasteFiles(view, Array.from(event.clipboardData?.files ?? []))
    },
    handleDrop(view, event, slice, moved) {
      if (moved || !event.dataTransfer?.files.length ||
          (slice.content.childCount > 1 && event.dataTransfer.getData?.('text/html'))) return false
      const target = dropTarget(view, event)
      return target ? pasteFiles(view, Array.from(event.dataTransfer.files), target) : false
    },
  },
  view() {
    return { destroy() { document.querySelector('.media-dialog, .image-size-menu')?.remove() } }
  },
})
