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
  const page = document.createElement('style')
  page.textContent = `@page{size:${req.width}in ${req.height}in;margin:0}html,body{margin:0;padding:0;background:#fff}.page{break-after:page;page-break-after:always;box-shadow:none!important;outline:none!important}.page:last-child{break-after:auto;page-break-after:auto}`
  document.head.append(page)
  document.body.innerHTML = req.pages
  // Force layout so the browser starts loading every face the pages use, then wait for them.
  void document.body.offsetHeight
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  await document.fonts.ready
  // Pictures are data: URLs; make sure each one is decoded before printing.
  await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {})))
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  return document.querySelectorAll('.page').length
}
