const month = new Intl.DateTimeFormat(undefined, { month: 'long' })

export function shortNoteDate(date: Date) {
  return [date.getFullYear() % 100, date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('/')
}

function calendarDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

export function noteDateGroup(modified: Date, today: Date) {
  const daysAgo = calendarDay(today) - calendarDay(modified)
  if (daysAgo <= 0) return 'Today'
  if (daysAgo === 1) return 'Yesterday'
  if (daysAgo <= 7) return 'Previous 7 Days'
  if (daysAgo <= 30) return 'Previous 30 Days'
  return modified.getFullYear() === today.getFullYear() ? month.format(modified) : String(modified.getFullYear())
}
