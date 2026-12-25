import { syncNotes } from './sync'
import type { SyncHost } from './sync'

const storageKey = 'girok-sync-key'
const editDelay = 2_000
const pollDelay = 30_000

// The Mac app's QR code opens this page with the key after the "#", which browsers don't send to the server.
function adoptKeyFromLink() {
  const key = new URLSearchParams(location.hash.slice(1)).get('key')
  if (!key) return
  // An installed app opens this link every time. An empty key means sync was turned off here on purpose.
  if (localStorage.getItem(storageKey) === null) localStorage.setItem(storageKey, key)
  // A Home Screen app on iOS doesn't share Safari's storage, so the key has to stay in the address it's made from.
  if ((navigator as { standalone?: boolean }).standalone !== false) history.replaceState(null, '', location.pathname)
  else document.querySelector<HTMLElement>('#sync-install')!.hidden = false
}

export function startSync(host: SyncHost) {
  const button = document.querySelector<HTMLButtonElement>('#sync-button')!
  const dialog = document.querySelector<HTMLDialogElement>('#sync-dialog')!
  const status = dialog.querySelector<HTMLElement>('#sync-status')!
  const input = dialog.querySelector<HTMLInputElement>('#sync-key')!
  const stop = dialog.querySelector<HTMLButtonElement>('#sync-stop')!
  adoptKeyFromLink()
  let key = localStorage.getItem(storageKey)
  let running = false
  let again = false
  let timer = 0
  let due = Infinity

  function show(state: 'off' | 'ok' | 'error', message: string) {
    button.dataset.state = state
    button.title = 'Sync: ' + message
    button.setAttribute('aria-label', button.title)
    status.textContent = message
    stop.hidden = !key
    dialog.querySelector<HTMLElement>('#sync-key-label')!.hidden = Boolean(key) && state === 'ok'
    dialog.querySelector<HTMLElement>('#sync-connect')!.hidden = Boolean(key) && state === 'ok'
  }

  function schedule(delay: number) {
    if (!key || Date.now() + delay >= due) return
    window.clearTimeout(timer)
    due = Date.now() + delay
    timer = window.setTimeout(run, delay)
  }

  async function run() {
    window.clearTimeout(timer)
    due = Infinity
    if (!key) return
    if (running) { again = true; return }
    running = true
    again = false
    const usedKey = key
    let settled = true
    try {
      settled = await syncNotes(host, (path, init) => fetch(path, {
        ...init, headers: { authorization: 'Bearer ' + usedKey }, signal: AbortSignal.timeout(60_000),
      }))
      if (key === usedKey) show('ok', 'Your notes are up to date.')
    } catch (error) {
      console.error(error)
      if (key === usedKey) show('error', error instanceof Error ? error.message : String(error))
    }
    running = false
    // Edits are still sent when the page is hidden, but there's nobody to fetch news for.
    if (again || !settled) schedule(editDelay)
    else if (!document.hidden) schedule(pollDelay)
  }

  function setKey(value: string | null) {
    key = value
    if (!key) return show('off', 'Sync is off. Enter the key you chose for your sync server.')
    show('ok', 'Syncing…')
    // Otherwise the browser may clear the library when it runs low on space.
    void navigator.storage?.persist?.()
    void run()
  }

  button.onclick = () => {
    input.value = ''
    dialog.showModal()
  }
  dialog.querySelector('form')!.onsubmit = event => {
    event.preventDefault()
    const value = input.value.trim()
    if (!value) return
    localStorage.setItem(storageKey, value)
    setKey(value)
  }
  dialog.querySelector<HTMLButtonElement>('#sync-close')!.onclick = () => dialog.close()
  stop.onclick = () => {
    localStorage.setItem(storageKey, '')
    setKey(null)
  }
  document.addEventListener('visibilitychange', () => void run())
  window.addEventListener('online', () => void run())
  setKey(key)
  return { edited: () => schedule(editDelay) }
}
