import { AsciiMath, TokenTypes } from 'asciimath-parser'
import katex from 'katex'

const multiplication = { type: TokenTypes.Const, tex: '\\times' }

// Let KaTeX choose inline/block layout instead of forcing display style in TeX.
const parser = new AsciiMath({
  display: false,
  symbols: { by: multiplication, cross: multiplication },
})

export function renderMath(source: string, block = false): string {
  return katex.renderToString(parser.toTex(source) || '\\square', {
    displayMode: block, throwOnError: false, trust: false,
    maxExpand: 1000, maxSize: 20,
  })
}
