// Cameras and picture editors write hidden details into a picture: where and
// when it was taken, the camera, the owner's name, sometimes a file path. The
// app uses pictures without them, so they aren't passed on in a PDF, Word file
// or ebook. The file in the book's images/ folder is left as it was added.
//
// Only whole blocks of the file are dropped; the picture itself is never
// re-compressed. Its colour profile and which way up it goes are kept.
import { sniffImage } from '../core/model'

const ascii = (b: Uint8Array, i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n))

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** Which way up the picture goes (1 to 8; 1 is as it is), from an Exif block's TIFF part. */
function orientation(t: Uint8Array): number {
  if (t.length < 14) return 1
  const le = t[0] === 0x49
  const v = new DataView(t.buffer, t.byteOffset, t.length)
  const at = v.getUint32(4, le)
  if (at + 2 > t.length) return 1
  const n = v.getUint16(at, le)
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12
    if (e + 12 > t.length) break
    if (v.getUint16(e, le) === 0x0112) {
      const o = v.getUint16(e + 8, le)
      return o >= 1 && o <= 8 ? o : 1
    }
  }
  return 1
}
/** An Exif TIFF part that says only which way up the picture goes. */
const onlyOrientation = (o: number): Uint8Array =>
  new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0])

function cleanJpeg(b: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = []
  let turn = 1
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) throw new Error('not a JPEG block')
    // A marker can have padding before it.
    while (b[i + 1] === 0xff) i++
    const m = b[i + 1]
    if (m === undefined) throw new Error('cut short')
    if (m === 0xd9) {
      kept.push(b.subarray(i, i + 2))
      // Phones put a second picture or a video after the end; it isn't kept.
      break
    }
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (!(end >= i + 4 && end <= b.length)) throw new Error('cut short')
    const isExif = m === 0xe1 && ascii(b, i + 4, 6) === 'Exif\0\0'
    if (isExif && turn === 1) turn = orientation(b.subarray(i + 10, end))
    // Kept of the APPn blocks: JFIF, the colour profile, and Adobe's note on how colours are stored.
    const app = m >= 0xe0 && m <= 0xef
    const useful = (m === 0xe0 && ascii(b, i + 4, 5) === 'JFIF\0') || (m === 0xe2 && ascii(b, i + 4, 12) === 'ICC_PROFILE\0') || (m === 0xee && ascii(b, i + 4, 5) === 'Adobe')
    if (m !== 0xfe && (!app || useful)) kept.push(b.subarray(i, end))
    i = end
    if (m === 0xda) {
      // The picture data runs to the next real marker.
      const from = i
      while (i < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && b[i + 1] !== 0xff && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      kept.push(b.subarray(from, i))
    }
  }
  const head = [b.subarray(0, 2)]
  // JFIF, where there is one, has to come first.
  if (kept[0]?.[1] === 0xe0) head.push(kept.shift()!)
  if (turn !== 1) {
    const t = onlyOrientation(turn)
    head.push(new Uint8Array([0xff, 0xe1, 0, t.length + 8, 0x45, 0x78, 0x69, 0x66, 0, 0]), t)
  }
  return join([...head, ...kept])
}

let crcTable: Uint32Array | null = null
function crc32(b: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
    return n
  })
  let c = 0xffffffff
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function cleanPng(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  const kept = [b.subarray(0, 8)]
  for (let i = 8; i + 12 <= b.length; ) {
    const end = i + 12 + v.getUint32(i)
    if (end > b.length) throw new Error('cut short')
    const type = ascii(b, i + 4, 4)
    if (type === 'eXIf') {
      const o = orientation(b.subarray(i + 8, end - 4))
      if (o !== 1) {
        const t = onlyOrientation(o)
        const c = new Uint8Array(t.length + 12)
        const cv = new DataView(c.buffer)
        cv.setUint32(0, t.length)
        c.set(b.subarray(i + 4, i + 8), 4)
        c.set(t, 8)
        cv.setUint32(t.length + 8, crc32(c.subarray(4, t.length + 8)))
        kept.push(c)
      }
    } else if (/^[A-Z]/.test(type) || /^(tRNS|gAMA|cHRM|sRGB|iCCP|cICP|sBIT|bKGD|pHYs|acTL|fcTL|fdAT)$/.test(type)) kept.push(b.subarray(i, end))
    i = end
    if (type === 'IEND') break
  }
  return join(kept)
}

function cleanWebp(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.length)
  const kept: Uint8Array[] = []
  let head: Uint8Array | null = null
  for (let i = 12; i + 8 <= b.length; ) {
    const size = v.getUint32(i + 4, true)
    const end = i + 8 + size
    if (end > b.length) throw new Error('cut short')
    const type = ascii(b, i, 4)
    if (type === 'VP8X') {
      head = b.slice(i, end)
      head[8] &= ~0x0c // no Exif, no XMP
      kept.push(head)
    } else if (type === 'EXIF' && head) {
      const at = ascii(b, i + 8, 6) === 'Exif\0\0' ? i + 14 : i + 8
      const o = orientation(b.subarray(at, end))
      if (o !== 1) {
        const t = onlyOrientation(o)
        head[8] |= 0x08
        kept.push(new Uint8Array([0x45, 0x58, 0x49, 0x46, t.length, 0, 0, 0]), t)
      }
    } else if (/^(VP8 |VP8L|ALPH|ICCP|ANIM|ANMF)$/.test(type)) {
      kept.push(b.subarray(i, end))
      if (size & 1) kept.push(new Uint8Array(1))
    }
    i = end + (size & 1)
  }
  const out = join([b.subarray(0, 12), ...kept])
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  return out
}

function cleanGif(b: Uint8Array): Uint8Array {
  const table = (flags: number): number => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0)
  let i = 13 + table(b[10])
  const kept = [b.subarray(0, i)]
  /** The end of a run of data blocks. */
  const blocks = (at: number): number => {
    while (b[at]) at += b[at] + 1
    if (at >= b.length) throw new Error('cut short')
    return at + 1
  }
  while (i < b.length) {
    if (b[i] === 0x3b) {
      kept.push(b.subarray(i, i + 1))
      break
    }
    let end: number
    let keep = true
    if (b[i] === 0x2c) end = blocks(i + 10 + table(b[i + 9]) + 1)
    else if (b[i] === 0x21) {
      end = blocks(i + 2)
      // Comments go, and app notes other than how often to repeat.
      if (b[i + 1] === 0xfe) keep = false
      if (b[i + 1] === 0xff) keep = /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(ascii(b, i + 3, 11))
    } else throw new Error('not a GIF block')
    if (keep) kept.push(b.subarray(i, end))
    i = end
  }
  return join(kept)
}

/** The picture without its hidden details. A file too odd to take apart is returned as it is. */
export function cleanImage(b: Uint8Array): Uint8Array {
  try {
    switch (sniffImage(b)) {
      case 'jpg':
        return cleanJpeg(b)
      case 'png':
        return cleanPng(b)
      case 'webp':
        return cleanWebp(b)
      case 'gif':
        return cleanGif(b)
      default:
        return b
    }
  } catch {
    return b
  }
}
