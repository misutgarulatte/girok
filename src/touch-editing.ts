import type { EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { formatContext } from './format-state'
import { renderMath } from './math'

// Shared by the web app's formatting bar and the iPhone app's native one.

// Autocorrect would rewrite code and formulas.
export function correctTyping(view: EditorView, relay: HTMLElement) {
  const context = formatContext(view.state)
  const on = context === 'text' || context === 'table'
  const { dom } = view
  if (view.composing || dom.getAttribute('autocorrect') === (on ? 'on' : 'off')) return
  dom.setAttribute('autocorrect', on ? 'on' : 'off')
  if (!view.hasFocus()) return
  // iOS reads this setting only when focus arrives from another field.
  relay.focus({ preventScroll: true })
  view.focus()
}

// The note shows a formula's source while it is being edited, so its result goes above the bar.
export function formulaPreview(root: HTMLElement, editor: () => EditorView | undefined) {
  const float = root.querySelector<HTMLElement>('#format-float')!
  const preview = root.querySelector<HTMLElement>('#format-preview')!
  let source: string | null = null
  return (state: EditorState) => {
    const formula = formatContext(state) === 'formula' ? state.selection.$from.parent : null
    const next = formula && formula.textContent
    if (next === source) return
    const height = float.offsetHeight
    source = next
    if (!next?.trim()) {
      preview.hidden = true
      return
    }
    try {
      preview.innerHTML = renderMath(next, !formula!.isInline)
      // A template such as ()/() has nothing to show until it is filled in.
      preview.hidden = !preview.querySelector('.katex-html')?.textContent?.replace(/[\s\u200b]/g, '')
    } catch {
      // Keep the last good result until the formula can be read again.
    }
    // The strip can grow over the line being typed.
    const view = editor()
    if (view && float.offsetHeight > height) view.dispatch(view.state.tr.scrollIntoView())
  }
}

// iOS slides the keyboard over the page instead of shrinking it.
export function fitToKeyboard() {
  const viewport = window.visualViewport
  function fit() {
    document.body.style.setProperty('--visible-height', viewport!.height + 'px')
    document.body.style.setProperty('--visible-top', viewport!.offsetTop + 'px')
  }
  viewport?.addEventListener('resize', fit)
  viewport?.addEventListener('scroll', fit)
}
