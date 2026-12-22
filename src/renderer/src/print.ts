// Loaded in a hidden window by the main process to make the PDF. It gets the
// already-paginated pages from the app window, so the PDF matches the preview.
import './fonts'
import './styles/book.css'
import type { PdfRequest } from '../../shared/api'

declare global {
  interface Window {
    __galleyPrint(req: PdfRequest): Promise<number>
  }
}

window.__galleyPrint = async (req: PdfRequest): Promise<number> => {
  document.title = req.title
  const root = document.documentElement
  root.className = req.rootClass
  root.setAttribute('style', req.rootStyle)
  const b = req.bleed || 0
  const W = req.width + b
  const H = req.height + 2 * b
  root.classList.add('print')
  root.classList.toggle('pdfx', !!req.pdfx)
  const page = document.createElement('style')
  page.textContent = `@page{size:${W}in ${H}in;margin:0}html,body{margin:0;padding:0;background:#fff}body>div{break-after:page;page-break-after:always}body>div:last-child{break-after:auto;page-break-after:auto}.sheet{position:relative;overflow:hidden}.page{box-shadow:none!important;outline:none!important}`
  document.head.append(page)
  document.body.innerHTML = req.pages
  // With bleed, each page sits on a larger sheet that has room past every edge but the bound one.
  if (b)
    for (const pg of Array.from(document.querySelectorAll<HTMLElement>('body > .page'))) {
      const sheet = document.createElement('div')
      sheet.className = 'sheet'
      sheet.style.cssText = `width:${W}in;height:${H}in`
      pg.style.cssText += `;position:absolute;top:${b}in;left:${pg.classList.contains('recto') ? 0 : b}in`
      pg.replaceWith(sheet)
      sheet.append(pg)
    }
  // Force layout so the browser starts loading every face the pages use, then wait for them.
  void document.body.offsetHeight
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  await document.fonts.ready
  // Pictures are data: URLs; make sure each one is decoded before printing.
  await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {})))
  // For PDF/X, pictures go in without the original's color profile or compression, to be turned gray.
  if (req.pdfx)
    for (const i of Array.from(document.images)) {
      if (!i.naturalWidth) continue
      const c = document.createElement('canvas')
      c.width = i.naturalWidth
      c.height = i.naturalHeight
      const g = c.getContext('2d', { alpha: false })!
      g.fillStyle = '#fff'
      g.fillRect(0, 0, c.width, c.height)
      g.drawImage(i, 0, 0)
      i.src = c.toDataURL('image/png')
      await i.decode()
    }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  return document.querySelectorAll('.page[data-n]').length
}
