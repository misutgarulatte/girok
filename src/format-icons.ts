// Line icons drawn to sit beside Apple's, on a 24-point grid.
const lines = (x: number, ys: number[], end = 20) => ys.map(y => `M${x} ${y}H${end}`).join('')
const dot = (x: number, y: number, r = 1.3) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`
const text = (value: string, x: number, y: number, size: number, extra = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" fill="currentColor" stroke="none" ${extra}>${value}</text>`
const triangle = (points: string) => `<path d="${points}" fill="currentColor" stroke="none"/>`

const mathText = 'font-family="ui-serif, Georgia, serif" font-style="italic"'

const shapes = {
  format: text('Aa', 12, 17.5, 17.5, 'font-weight="500"'),
  bold: text('B', 12, 18.2, 18, 'font-weight="700"'),
  italic: text('I', 12, 18.2, 18.5, 'font-family="ui-serif, Georgia, serif" font-style="italic" font-weight="500"'),
  highlight: '<path d="M7 14.5 15.6 4.8a1.7 1.7 0 0 1 2.5-.1l.9.9a1.7 1.7 0 0 1 0 2.5L9.5 16.8 6 17.6zM14 6.7l3.2 3.2M4 21h16"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.7 5l-3.4 14"/>',
  bullets: dot(4.5, 6) + dot(4.5, 12) + dot(4.5, 18) + `<path d="${lines(9, [6, 12, 18], 21)}"/>`,
  numbers: text('1', 4.5, 8.2, 7, 'font-weight="600"') + text('2', 4.5, 14.5, 7, 'font-weight="600"') +
    text('3', 4.5, 20.8, 7, 'font-weight="600"') + `<path d="${lines(9, [6, 12, 18], 21)}"/>`,
  outdent: `<path d="${lines(3, [5, 9.7, 14.4, 19], 14.5)}"/>` + triangle('M21.5 8.7v6.6L17.2 12z'),
  indent: `<path d="${lines(9.5, [5, 9.7, 14.4, 19], 21)}"/>` + triangle('M2.5 8.7v6.6L6.8 12z'),
  center: '<path d="M4 5.5h16M7 10h10M4 14.5h16M7 19h10"/>',
  link: '<path d="M10.2 13.8a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M13.8 10.2a4 4 0 0 0-5.7 0l-3.6 3.6a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
  open: '<path d="M10 5H7a2.5 2.5 0 0 0-2.5 2.5V17A2.5 2.5 0 0 0 7 19.5h9.5A2.5 2.5 0 0 0 19 17v-3M14 4.5h5.5V10M19.5 4.5 11 13"/>',
  photo: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.3" cy="9.5" r="1.6"/><path d="m3.5 17 4.8-4.2 3.2 2.8 4.3-4.6 5 4.8"/>',
  web: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c-5.3 5-5.3 12 0 17M12 3.5c5.3 5 5.3 12 0 17"/>',
  table: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9.7h18M3 14.3h18M12 5v14"/>',
  math: '<path d="M17.5 7.5V5h-11l6 7-6 7h11v-2.5"/>',
  undo: '<path d="M8.5 4.5 4 9l4.5 4.5M4.5 9H14a5.5 5.5 0 0 1 0 11h-3.5"/>',
  redo: '<path d="M15.5 4.5 20 9l-4.5 4.5M19.5 9H10a5.5 5.5 0 0 0 0 11h3.5"/>',
  heading: text('H', 12, 18.2, 18, 'font-weight="700"'),
  subheading: text('H', 12, 17, 14, 'font-weight="700"'),
  codeBlock: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7.5 9 3 3-3 3M12.5 15H16"/>',
  mathBlock: '<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M15 9V7.8H8.6L12 12l-3.4 4.2H15V15"/>',
  root: '<path d="M3 13.5h2.3L8.5 20l4-15.5H21"/>' + text('x', 16, 17.5, 11, mathText),
  fraction: '<path d="M5.5 12h13"/><rect x="9" y="3.5" width="6" height="5" rx="1"/><rect x="9" y="15.5" width="6" height="5" rx="1"/>',
  power: text('x', 9, 19, 17, mathText) + text('n', 17.5, 10.5, 11, mathText),
  subscript: text('x', 9, 15.5, 17, mathText) + text('n', 17.5, 20.5, 11, mathText),
  symbols: text('αβ', 12, 17, 16, mathText),
  parentheses: text('( )', 12, 17.5, 17), braces: text('{ }', 12, 17.5, 17), brackets: text('[ ]', 12, 17.5, 17),
  quotes: text('" "', 12, 20, 19), equals: text('=', 12, 18, 19), semicolon: text(';', 12, 17, 20),
  tab: text('tab', 12, 16.5, 13, 'font-weight="500"'),
  next: '<path d="M4 12h12M11.5 7.5 16 12l-4.5 4.5M20 5.5v13"/>',
  addRow: '<rect x="3" y="4" width="18" height="8" rx="2"/><path d="M12 4v8M12 15.5v6M9 18.5h6"/>',
  addColumn: '<rect x="4" y="3" width="8" height="18" rx="2"/><path d="M4 12h8M15.5 12h6M18.5 9v6"/>',
  removeRow: '<rect x="3" y="4" width="18" height="8" rx="2"/><path d="M12 4v8M9 18.5h6"/>',
  removeColumn: '<rect x="4" y="3" width="8" height="18" rx="2"/><path d="M4 12h8M15.5 12h6"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
}
export type IconName = keyof typeof shapes

export const icon = (name: IconName) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${shapes[name]}</svg>`
