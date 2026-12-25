// Trackpads send horizontal wheel deltas. Touchscreens report pointer coordinates.
export function noteSwipe(list: HTMLElement) {
  let revealed: HTMLElement | undefined
  const width = 52
  let offset = 0
  let start: { row: HTMLElement; x: number; y: number; offset: number } | undefined
  let swipeClick = false
  let wheelTimer: number
  const rowAt = (event: Event) => (event.target as Element).closest<HTMLElement>('.note-row')

  function close() {
    window.clearTimeout(wheelTimer)
    if (revealed) {
      delete revealed.dataset.dragging
      delete revealed.dataset.swipe
      revealed.style.removeProperty('--swipe-offset')
    }
    revealed = undefined
    offset = 0
  }

  function move(row: HTMLElement, value: number, dragging: boolean) {
    if (row !== revealed) close()
    revealed = row
    offset = Math.max(-width, Math.min(width, value))
    if (dragging) row.dataset.dragging = ''
    else delete row.dataset.dragging
    row.dataset.swipe = offset < 0 ? 'delete' : 'pin'
    row.style.setProperty('--swipe-offset', offset + 'px')
  }

  function settle() {
    if (!revealed || Math.abs(offset) < width / 2) close()
    else move(revealed, Math.sign(offset) * width, false)
  }

  list.addEventListener('wheel', event => {
    const row = rowAt(event)
    if (!row || event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
    event.preventDefault()
    const delta = event.deltaX * (event.deltaMode === 1 ? 16 : 1)
    move(row, (row === revealed ? offset : 0) - delta, true)
    window.clearTimeout(wheelTimer)
    wheelTimer = window.setTimeout(settle, 90)
  }, { passive: false })

  list.addEventListener('pointerdown', event => {
    swipeClick = false
    const row = rowAt(event)
    start = row && event.isPrimary && event.pointerType !== 'mouse'
      ? { row, x: event.clientX, y: event.clientY, offset: row === revealed ? offset : 0 } : undefined
  })
  list.addEventListener('pointermove', event => {
    if (!start || !event.isPrimary) return
    const dx = event.clientX - start.x
    if (!swipeClick && (Math.abs(dx) < 5 || Math.abs(dx) <= Math.abs(event.clientY - start.y))) return
    swipeClick = true
    move(start.row, start.offset + dx, true)
  })
  function endTouch() {
    if (start && swipeClick) settle()
    start = undefined
  }
  list.addEventListener('pointercancel', endTouch)
  list.addEventListener('pointerup', endTouch)
  document.addEventListener('pointerdown', event => {
    if (revealed && !revealed.contains(event.target as Node)) close()
  })
  list.addEventListener('click', event => {
    if (swipeClick) {
      swipeClick = false
      event.stopPropagation()
      return
    }
    if (revealed && rowAt(event) === revealed && (event.target as Element).closest('.select-note')) {
      event.stopPropagation()
      close()
    }
  }, { capture: true })
  list.addEventListener('contextmenu', event => {
    const row = rowAt(event)
    if (!row) return
    event.preventDefault()
    move(row, -width, false)
    row.querySelector<HTMLButtonElement>('.delete-note')?.focus()
  })
  list.addEventListener('keydown', event => {
    const row = rowAt(event)
    if (!row || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'Escape' && revealed) {
      close()
      row.querySelector<HTMLButtonElement>('.select-note')?.focus()
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const action = event.key === 'ArrowLeft' ? 'delete' : 'pin'
      move(row, action === 'pin' ? width : -width, false)
      row.querySelector<HTMLButtonElement>('.' + action + '-note')?.focus()
    } else return
    event.preventDefault()
  })
}
