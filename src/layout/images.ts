// The open book's pictures, held in memory once read from its images/ folder,
// so the editor, the page preview and every export can use them without
// asking the main process again. No Electron imports.
import { imageMime } from '../core/model'
import { cleanImage } from './clean-image'

export interface ImageInfo {
  name: string
  data: Uint8Array
  mime: string
  /** A data: URL, for <img> in the editor, the preview and the PDF. */
  url: string
  /** Size in pixels, read from the file's header (0 if it couldn't be read). */
  w: number
  h: number
}

const images = new Map<string, ImageInfo>()

function base64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Width and height in pixels from a PNG, GIF, JPEG or WebP header. */
export function imageSize(b: Uint8Array): { w: number; h: number } {
  const u16 = (i: number, le = false): number => (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1])
  const u32 = (i: number): number => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
  const u24le = (i: number): number => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)
  if (b[0] === 0x89 && b[1] === 0x50) return { w: u32(16), h: u32(20) }
  if (b[0] === 0x47 && b[1] === 0x49) return { w: u16(6, true), h: u16(8, true) }
  if (b[0] === 0x52 && b[8] === 0x57) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15])
    if (chunk === 'VP8X') return { w: u24le(24) + 1, h: u24le(27) + 1 }
    if (chunk === 'VP8L') {
      const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)
      return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }
    }
    if (chunk === 'VP8 ') return { w: u16(26, true) & 0x3fff, h: u16(28, true) & 0x3fff }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++
        continue
      }
      const m = b[i + 1]
      // Start-of-frame markers carry the size; others are skipped by their length.
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: u16(i + 7), h: u16(i + 5) }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2
        continue
      }
      i += 2 + u16(i + 2)
    }
  }
  return { w: 0, h: 0 }
}

/** Keeps a picture for use, without the hidden details (place, camera, owner) that its file may hold. */
export function setImage(name: string, file: Uint8Array): ImageInfo {
  const data = cleanImage(file)
  const mime = imageMime(name)
  const info = { name, data, mime, url: `data:${mime};base64,${base64(data)}`, ...imageSize(data) }
  images.set(name, info)
  return info
}
export const getImage = (name: string): ImageInfo | undefined => images.get(name)
export const removeImages = (names: string[]): void => names.forEach((n) => void images.delete(n))
export const clearImages = (): void => images.clear()
/** Height over width, for laying out a picture before it has loaded; 2:3 if unknown. */
export const ratio = (name: string): number => {
  const i = images.get(name)
  return i && i.w && i.h ? i.h / i.w : 2 / 3
}
