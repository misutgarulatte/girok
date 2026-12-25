// Keep pasted HTML and user-entered URLs out of executable URL schemes.
export function linkURL(value: string): string | null {
  const url = value.trim()
  if (!/^(https?:\/\/|mailto:)/i.test(url) || /[\s\u0000-\u001f]/.test(url)) return null
  try { return new URL(url).href } catch { return null }
}

export function imageURL(value: string): string | null {
  const url = value.trim()
  if (/^data:image\/(png|jpeg|gif|webp|avif|bmp);base64,[a-z0-9+/=]+$/i.test(url)) return url
  const parsed = linkURL(url)
  return parsed && /^https?:/i.test(parsed) ? parsed : null
}
