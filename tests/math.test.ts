import assert from 'node:assert/strict'
import test from 'node:test'
import { renderMath } from '../src/math.ts'

test('note-taking syntax renders fractions, roots, symbols, scripts, and sums', () => {
  for (const [source, expected] of [
    ['(a+b)/(c+d)', /<mfrac>/],
    ['sqrt(x)', /<msqrt>/],
    ['alpha + beta <= pi', /α.*β.*[≤⩽].*π/s],
    ['2 by 3', /<mo>×<\/mo>/],
    ['u cross v', /<mo>×<\/mo>/],
    ['x_(i+1)^2', /<msubsup>/],
    ['sum_(i=1)^n i', /∑/],
    ['"speed" = d/t', /<mtext>speed<\/mtext>/],
  ] as const) {
    const html = renderMath(source)
    assert.doesNotMatch(html, /katex-error/, source)
    assert.match(html, expected, source)
  }
})

test('inline and block formulas retain the appropriate layout', () => {
  assert.doesNotMatch(renderMath('1/2'), /katex-display|displaystyle/)
  assert.match(renderMath('1/2', true), /katex-display/)
  assert.match(renderMath('x^2\n+y^2', true), /<msup>/)
})

test('empty and unfinished input renders without breaking editing', () => {
  for (const source of ['', '   ', 'sqrt(', 'x/', 'sum_', 'x^']) {
    assert.doesNotThrow(() => renderMath(source), source)
  }
  assert.match(renderMath(''), /□/)
})

test('quoted source is escaped in rendered output', () => {
  const html = renderMath('"<img src=x onerror=alert(1)>"')
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /&lt;img/)
})
