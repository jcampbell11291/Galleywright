// The book fonts, so a scene is typed in the face it will be printed in. Only
// the Western European letters are packed; others fall back to the phone's serif.
const urls = import.meta.glob<string>('../../node_modules/@fontsource/*/files/*-latin-{400,700}-{normal,italic}.woff2', { query: '?url', import: 'default', eager: true })
const slug = (font: string): string => font.toLowerCase().replace(/\s+/g, '-')

export function loadFonts(fonts: string[]): void {
  for (const font of fonts)
    for (const weight of ['400', '700'])
      for (const style of ['normal', 'italic']) {
        const url = urls[`../../node_modules/@fontsource/${slug(font)}/files/${slug(font)}-latin-${weight}-${style}.woff2`]
        if (url) document.fonts.add(new FontFace(font, `url(${url})`, { weight, style }))
      }
}
