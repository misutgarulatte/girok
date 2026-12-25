import type { EditorState } from 'prosemirror-state'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { mountFormatBar } from './format-bar'
import { handleNoteZoom, mountNoteEditor } from './note-editor'
import { noteSwipe } from './note-swipe'
import { noteDateGroup, shortNoteDate } from './note-dates'
import { openLibrary, newNote, notePreview, readNote, writeNote } from './library'
import type { Note } from './library'
import { finishTags, tagKey, tagsIn, tagNames } from './tags'
import { startSync } from './web-sync'

const timestamp = document.querySelector<HTMLTimeElement>('.note time')!
const list = document.querySelector<HTMLElement>('#notes')!
const tagList = document.querySelector<HTMLElement>('#tag-list')!
const add = document.querySelector<HTMLButtonElement>('#new-note')!
const libraryError = document.querySelector<HTMLElement>('#library-error')!
const saveError = document.querySelector<HTMLElement>('#save-error')!
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
let editor: EditorView | undefined
// Phones show either the list or the note, so "folded" means the note is showing.
const narrow = matchMedia('(max-width: 700px)')
const touch = matchMedia('(pointer: coarse)')

const sidebarToggle = document.querySelector<HTMLButtonElement>('#sidebar-toggle')!
function toggleSidebar() { foldSidebar(!document.body.classList.contains('sidebar-folded')) }

function foldSidebar(folded: boolean) {
  document.body.classList.toggle('sidebar-folded', folded)
  document.querySelector<HTMLElement>('.library')!.inert = folded
  sidebarToggle.setAttribute('aria-expanded', String(!folded))
  sidebarToggle.title = folded ? 'Show sidebar' : 'Hide sidebar'
  sidebarToggle.setAttribute('aria-label', sidebarToggle.title)
}

sidebarToggle.onclick = toggleSidebar

async function start() {
  const library = await openLibrary()
  const { notes, save, remove } = library
  noteSwipe(list)
  const states = new Map<string, EditorState>()
  const tags = new Map<string, string[]>()
  const failed = new Set<string>()
  const deleting = new Set<string>()
  document.querySelector<HTMLButtonElement>('#retry-save')!.onclick = () => {
    for (const id of failed) {
      if (!deleting.has(id)) persist(notes.get(id)!)
    }
  }
  for (const note of notes.values()) tags.set(note.id, tagNames(tagsIn(note.doc)))
  let active: Note
  let draftId: string | undefined
  let sync: ReturnType<typeof startSync> | undefined
  let formatBar: ReturnType<typeof mountFormatBar> | undefined
  const noteHistory: string[] = []
  let historyIndex = -1
  const filters = new Map<string, 'include' | 'exclude'>()
  const clearTags = document.querySelector<HTMLButtonElement>('#clear-tags')!

  const folded = new Set<string>()

  function sectionToggle(label: string, content: HTMLElement) {
    const button = document.createElement('button')
    button.className = 'section-toggle'
    button.textContent = label
    button.setAttribute('aria-controls', content.id)
    function update(expanded: boolean) {
      content.hidden = !expanded
      button.setAttribute('aria-expanded', String(expanded))
    }
    update(!folded.has(label))
    let motion: Animation | undefined
    button.onclick = () => {
      const expanded = folded.has(label)
      if (expanded) folded.delete(label)
      else folded.add(label)

      const isTags = content === tagList
      const panel = isTags ? content.closest<HTMLElement>('.library-tags')! : content
      const start = panel.getBoundingClientRect().height
      motion?.cancel()
      update(expanded)
      content.inert = !expanded
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const end = panel.getBoundingClientRect().height
      content.hidden = false
      const dimension = isTags ? 'flexBasis' : 'height'
      motion = panel.animate([
        { [dimension]: start + 'px', overflow: 'hidden' },
        { [dimension]: end + 'px', overflow: 'hidden' },
      ], { duration: 180, easing: 'ease-out' })
      motion.onfinish = () => { content.hidden = !expanded }
    }
    return button
  }

  document.querySelector('#tags-heading')!.replaceChildren(sectionToggle('Tags', tagList))

  function matchesFilter(note: Note) {
    const names = tags.get(note.id) ?? []
    for (const [key, mode] of filters) {
      if (names.some(name => tagKey(name) === key) !== (mode === 'include')) return false
    }
    return true
  }

  clearTags.onclick = () => {
    filters.clear()
    render()
    document.querySelector<HTMLButtonElement>('#tags-heading button')?.focus()
  }

  tagList.onclick = event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button')
    if (!button) return
    editor!.dispatch(finishTags(editor!.state.tr))
    const mode = filters.get(button.value)
    if (mode === 'exclude') filters.delete(button.value)
    else filters.set(button.value, mode === 'include' ? 'exclude' : 'include')
    const next = matchesFilter(active) ? active : sorted().find(matchesFilter)
    if (next && next !== active) open(next)
    else render()
    tagList.querySelector<HTMLButtonElement>(`[value="${CSS.escape(button.value)}"]`)?.focus({ preventScroll: true })
  }

  function renderTags() {
    const names = new Map<string, string>()
    for (const group of tags.values()) {
      for (const name of group) names.set(tagKey(name), name)
    }
    for (const key of filters.keys()) if (!names.has(key)) filters.delete(key)
    clearTags.hidden = !filters.size
    const previous = new Map(Array.from(tagList.querySelectorAll('button'), button => [button.value, button]))
    const buttons = [...names].sort((a, b) => a[1].localeCompare(b[1])).map(([key, name]) => {
      const button = previous.get(key) ?? document.createElement('button')
      button.value = key
      button.textContent = name
      const mode = filters.get(key)
      button.dataset.filter = mode ?? 'neutral'
      button.setAttribute('aria-pressed', String(Boolean(mode)))
      button.setAttribute('aria-label', name + (mode === 'include' ? ', included' : mode === 'exclude' ? ', excluded' : ', neutral'))
      button.title = mode === 'include' ? 'Click to exclude' : mode === 'exclude' ? 'Click to remove filter' : 'Click to include'
      return button
    })
    if (buttons.length !== tagList.children.length || buttons.some((button, i) => tagList.children[i] !== button)) {
      tagList.replaceChildren(...buttons)
    }
  }

  function persist(note: Note) {
    if (note.id === draftId) draftId = undefined
    sync?.edited()
    void save(note).then(() => {
      if (notes.get(note.id) !== note) return
      failed.delete(note.id)
      saveError.hidden = !failed.size
    }).catch(() => {
      if (notes.get(note.id) !== note) return
      failed.add(note.id)
      saveError.hidden = false
    })
  }

  function sorted() {
    return [...notes.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      b.modified.localeCompare(a.modified) || a.id.localeCompare(b.id))
  }

  function sectionOf(note: Note, today: Date) {
    return note.pinned ? 'Pinned' : noteDateGroup(new Date(note.modified), today)
  }

  function render() {
    renderTags()
    list.replaceChildren()
    const today = new Date()
    let group: HTMLElement | undefined
    for (const note of sorted().filter(matchesFilter)) {
      const section = sectionOf(note, today)
      if (group?.dataset.section !== section) {
        group = document.createElement('div')
        group.dataset.section = section
        group.id = 'notes-' + section.replaceAll(' ', '-')

        const heading = document.createElement('h2')
        heading.append(sectionToggle(section, group))
        list.append(heading, group)
      }
      const row = document.createElement('div')
      row.className = 'note-row'
      const select = document.createElement('button')
      select.className = 'select-note'
      select.setAttribute('aria-current', String(note.id === active.id))
      const title = document.createElement('strong')
      title.textContent = note.doc.firstChild?.textContent.trim() || 'Untitled'
      const details = document.createElement('small')
      const date = document.createElement('time')
      date.dateTime = note.modified
      date.textContent = shortNoteDate(new Date(note.modified))
      details.append(date)
      const text = notePreview(note.doc)
      if (text) {
        const preview = document.createElement('span')
        preview.textContent = text
        details.append(preview)
      }
      select.append(title, details)
      select.onclick = () => {
        open(note)
        if (narrow.matches) foldSidebar(true)
      }
      const pin = document.createElement('button')
      pin.className = 'pin-note'
      pin.title = note.pinned ? 'Unpin' : 'Pin'
      pin.setAttribute('aria-label', pin.title + ' ' + title.textContent)
      pin.innerHTML = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"
        fill="${note.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7"
        stroke-linecap="round" stroke-linejoin="round" transform="rotate(35)">
        <path d="M8 3h8l-1 2v5l3 4v1H6v-1l3-4V5z"/><path d="M12 15v6"/>
      </svg>`
      pin.onclick = () => {
        const updated = { ...note, pinned: !note.pinned }
        notes.set(note.id, updated)
        if (active.id === note.id) active = updated
        persist(updated)
        render()
        list.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(note.id)}"] .select-note`)?.focus()
      }
      row.dataset.id = note.id
      const trash = document.createElement('button')
      trash.className = 'delete-note'
      trash.title = 'Delete'
      trash.setAttribute('aria-label', 'Delete ' + title.textContent)
      trash.innerHTML = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 10v8m4-8v8"/>
      </svg>`
      trash.onclick = () => deleteNote(note)
      row.append(select, pin, trash)
      group.append(row)
    }
    if (!list.childElementCount) list.textContent = 'No matching notes'
    timestamp.dateTime = active.modified
    timestamp.textContent = timeFormat.format(new Date(active.modified))
  }

  function open(note: Note, fromHistory = false) {
    if (editor && active.id === note.id) { focusEditor(); return }
    if (editor) {
      if (active.id === draftId) {
        notes.delete(active.id)
        draftId = undefined
      } else if (notes.has(active.id)) {
        editor.dispatch(finishTags(editor.state.tr))
        states.set(active.id, editor.state)
      }
      editor.destroy()
    }
    active = note
    if (!fromHistory) {
      noteHistory.length = historyIndex + 1
      noteHistory.push(note.id)
      historyIndex++
    }
    mount(states.get(note.id))
    document.querySelector('main')!.scrollTop = 0
    render()
    focusEditor()
    list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }

  // Focusing raises the on-screen keyboard, which is only welcome in a new note.
  function focusEditor() {
    if (!touch.matches || active.id === draftId) editor!.focus()
  }

  function mount(state: EditorState | undefined) {
    const { id, doc, foldedHeadings } = active
    function* otherTags() {
      for (const [other, names] of tags) if (other !== id) yield* names
    }
    editor = mountNoteEditor(doc, foldedHeadings, state, otherTags, (doc, foldedHeadings, contentChanged) => {
      active = { ...active, doc, foldedHeadings, modified: contentChanged ? new Date().toISOString() : active.modified }
      notes.set(active.id, active)
      tags.set(active.id, tagNames(tagsIn(doc)))
      persist(active)
      render()
    }, () => formatBar?.update())
    formatBar?.update()
  }

  function navigateHistory(direction: -1 | 1) {
    for (let i = historyIndex + direction; i >= 0 && i < noteHistory.length; i += direction) {
      const note = notes.get(noteHistory[i])
      if (!note || note.id === active.id) continue
      historyIndex = i
      open(note, true)
      return
    }
  }

  function navigateSidebar(direction: -1 | 1) {
    const ordered = sorted()
    const current = ordered.findIndex(note => note.id === active.id)
    const today = new Date()
    for (let i = current + direction; i >= 0 && i < ordered.length; i += direction) {
      const note = ordered[i]
      if (!matchesFilter(note) || folded.has(sectionOf(note, today))) continue
      open(note)
      return
    }
  }

  async function deleteNote(note: Note) {
    if (deleting.has(note.id)) return
    deleting.add(note.id)
    try {
      if (note.id !== draftId) await remove(note.id)
    } catch {
      libraryError.textContent = 'Could not delete the note. Try deleting it again.'
      libraryError.hidden = false
      return
    } finally {
      deleting.delete(note.id)
    }
    libraryError.hidden = true
    // Edits made while deletion was pending have already queued a newer save.
    if (notes.get(note.id) !== note) return
    discard(note.id)
    sync?.edited()
  }

  function discard(id: string) {
    failed.delete(id)
    saveError.hidden = !failed.size
    notes.delete(id)
    tags.delete(id)
    states.delete(id)
    if (id === draftId) draftId = undefined
    if (id === active.id) {
      const remaining = sorted()
      const next = remaining.find(matchesFilter) ?? remaining[0]
      if (next) open(next)
      else create()
    } else render()
  }

  let renderFrame = 0
  function renderSoon() {
    cancelAnimationFrame(renderFrame)
    renderFrame = requestAnimationFrame(() => {
      const row = document.activeElement?.closest<HTMLElement>('.note-row')?.dataset.id
      render()
      if (row) list.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(row)}"] .select-note`)?.focus({ preventScroll: true })
    })
  }

  // Shows a version of a note that came from another device.
  function replace(note: Note) {
    const previous = notes.get(note.id)
    notes.set(note.id, note)
    tags.set(note.id, tagNames(tagsIn(note.doc)))
    const sameText = previous?.doc.eq(note.doc) && previous.foldedHeadings.join() === note.foldedHeadings.join()
    if (!sameText) states.delete(note.id)
    if (note.id === active.id) {
      active = note
      if (!sameText) {
        const main = document.querySelector('main')!
        const { scrollTop } = main
        const focused = editor!.hasFocus()
        const { head } = editor!.state.selection
        editor!.destroy()
        mount(undefined)
        const { state } = editor!
        const position = state.doc.resolve(Math.min(head, state.doc.content.size))
        editor!.dispatch(state.tr.setSelection(TextSelection.near(position)))
        if (focused) editor!.focus()
        main.scrollTop = scrollTop
      }
    }
    renderSoon()
  }

  function create() {
    filters.clear()
    folded.delete('Today')
    if (draftId) {
      render()
      editor?.focus()
      return
    }
    const note = newNote()
    notes.set(note.id, note)
    draftId = note.id
    open(note)
  }
  add.onclick = () => {
    if (document.querySelector('dialog[open]')) return
    if (narrow.matches) foldSidebar(true)
    create()
  }
  add.disabled = false
  document.addEventListener('keydown', event => {
    if (!event.metaKey || event.altKey || event.ctrlKey || event.defaultPrevented ||
        event.isComposing || document.querySelector('dialog[open]')) return
    if (handleNoteZoom(event)) return
    if (!event.shiftKey && event.key.toLowerCase() === 'n') {
      event.preventDefault()
      if (!event.repeat) add.click()
      return
    }
    const direction = event.key === '[' || event.key === '{' ? -1
      : event.key === ']' || event.key === '}' ? 1 : 0
    if (direction === 0) return
    event.preventDefault()
    if (event.shiftKey) navigateSidebar(direction)
    else navigateHistory(direction)
  })
  if (notes.size) open(sorted()[0])
  else create()
  formatBar = mountFormatBar(() => editor)
  sync = startSync({
    ...library,
    *notes() { for (const note of notes.values()) if (note.id !== draftId) yield note },
    get: id => notes.get(id),
    read: json => readNote(json as Parameters<typeof readNote>[0]),
    write: writeNote,
    replaceable: id => id !== active.id || !editor!.composing && !document.querySelector('dialog[open]:not(#sync-dialog)'),
    receive(note, entry) {
      if (notes.get(note.id) !== note) replace(note)
      return library.receive(note, entry)
    },
    drop(id) {
      discard(id)
      return library.drop(id)
    },
  })

  function refreshAtMidnight() {
    const midnight = new Date()
    midnight.setHours(24, 0, 0, 0)
    window.setTimeout(() => {
      render()
      refreshAtMidnight()
    }, midnight.getTime() - Date.now())
  }
  refreshAtMidnight()
}

async function openOnce() {
  // Each tab holds the library in memory, so a second one would save over the first one's edits.
  if (navigator.locks) {
    const waiting = window.setTimeout(() => {
      libraryError.textContent = 'Girok is open in another tab. Close it to continue here.'
      libraryError.hidden = false
    }, 1000)
    await new Promise<void>((resolve, reject) => {
      navigator.locks.request('girok-library', () => {
        resolve()
        return new Promise(() => {})
      }).catch(reject)
    })
    window.clearTimeout(waiting)
    libraryError.hidden = true
  }
  await start()
}

openOnce().catch(error => {
  libraryError.textContent = 'Could not open the note library. ' + String(error)
  libraryError.hidden = false
})

if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js')
