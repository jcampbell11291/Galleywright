// Uses the installed app the way a writer would, through its debugging port.
import { chromium } from '@playwright/test'
const b = await chromium.connectOverCDP('http://127.0.0.1:9333')
const p = b.contexts()[0].pages()[0]
const mark = (s) => console.log('MARK', new Date().toISOString(), s)
mark('open'); await p.locator('#wrecent button', { hasText: 'Audit' }).first().click(); await p.waitForTimeout(4000)
await p.locator('#ed .ProseMirror').click(); await p.keyboard.type(' More words typed here.')
mark('panels')
for (const k of ['F7', 'Shift+F7', 'Control+4', 'Control+1', 'Control+2', 'Control+Shift+R', 'Control+Shift+5']) { await p.keyboard.press(k); await p.waitForTimeout(1500) }
await p.keyboard.press('Escape')
mark('paste'); await p.evaluate(() => { const d = new DataTransfer(); d.setData('text/html', '<link rel="dns-prefetch" href="//t1.example-track.com"><p>x<img src="https://t4.example-track.com/p.png"><a href="https://t5.example-track.com">l</a><img src="//t6.example-track.com/a.png"><img src="file://t7.example-track.com/s/a.png"></p>'); document.querySelector('#ed .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) })
await p.waitForTimeout(4000)
mark('voices'); await p.evaluate(() => speechSynthesis.getVoices()); await p.waitForTimeout(3000)
const v = await p.evaluate(() => speechSynthesis.getVoices().map((v) => [v.name, v.voiceURI, v.lang, v.localService])); console.log(JSON.stringify(v))
for (const x of v) { mark('speak ' + x[0]); console.log(await p.evaluate((n) => new Promise((r) => { const u = new SpeechSynthesisUtterance('The lamps went out on the avenue and nobody moved.'); u.voice = speechSynthesis.getVoices().find((v) => v.name === n); u.onend = () => r('ended'); u.onerror = (e) => r('error ' + e.error); speechSynthesis.speak(u); setTimeout(() => r('timeout'), 20000) }), x[0])) }
mark('hostile series'); await p.reload().catch(() => {}); await p.waitForTimeout(4000)
await p.locator('#wrecent button', { hasText: 'Hostile' }).first().click({ timeout: 10000 }).catch((e) => console.log('hostile click', e.message.slice(0, 200))); await p.waitForTimeout(8000)
console.log('title', await p.title(), (await p.locator('body').innerText()).includes('network folder'))
// Proof that the watch would see the app going online: the only lookup made on purpose.
mark('control'); await p.evaluate(() => { const l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = 'https://control-galleywright.example.com'; document.head.append(l) }); await p.waitForTimeout(5000)
mark('done'); await b.close()
