// Automated Host-view acceptance test against the real local stack (run via scripts/e2e.sh).
//
// Drives the Host page in headless Chromium while two `wsclient` guests (ann, bob) add songs,
// vote, and watch what happens. Covers the manual Phase 4 checklist except what needs a human:
// ad-free Premium playback and how the stream looks on Discord.
//
// Env: BASE (default http://localhost:5173), WS_URL (default ws://localhost:8080/ws),
//      WSCLIENT (path to the wsclient binary), OUT (screenshot dir), CHROMIUM_PATH (optional).
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const BASE = process.env.BASE ?? 'http://localhost:5173'
const WS_URL = process.env.WS_URL ?? 'ws://localhost:8080/ws'
const WSCLIENT = process.env.WSCLIENT
const OUT = process.env.OUT ?? 'e2e/artifacts'
mkdirSync(OUT, { recursive: true })

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH
  const cache = join(homedir(), '.cache', 'ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : []
  for (const d of dirs) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
      const p = join(cache, d, sub)
      if (existsSync(p)) return p
    }
  }
  throw new Error('No Chromium found. Run `npx playwright install chromium` or set CHROMIUM_PATH.')
}

const results = []
const ok = (name, detail = '') => { results.push(['PASS', name]); console.log(`  \x1b[32mPASS\x1b[0m ${name} ${detail}`) }
const fail = (name, detail = '') => { results.push(['FAIL', name]); console.log(`  \x1b[31mFAIL\x1b[0m ${name} ${detail}`) }
const check = (cond, name, detail = '') => (cond ? ok(name, detail) : fail(name, detail))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(step)
  }
  return null
}

function guest(nick, code) {
  const p = spawn(WSCLIENT, ['-url', WS_URL, '-room', code, '-nick', nick], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const collect = (d) => lines.push(...String(d).split('\n').filter(Boolean))
  p.stdout.on('data', collect)
  p.stderr.on('data', collect)
  return {
    say: (cmd) => p.stdin.write(cmd + '\n'),
    has: (re) => lines.some((l) => re.test(l)),
    count: (re) => lines.filter((l) => re.test(l)).length,
    tail: (n = 6) => lines.slice(-n).join('\n'),
    kill: () => p.kill(),
  }
}

if (!WSCLIENT) throw new Error('WSCLIENT env var (path to the wsclient binary) is required')
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
const consoleErrors = []
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
page.on('pageerror', (e) => consoleErrors.push(String(e)))

const titles = () => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => `${e.dataset.title} (${e.dataset.votes})`))
const nowTitle = () => page.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => null)
const shot = (name) => page.screenshot({ path: join(OUT, name) })

let ann, bob
try {
  console.log('Host view e2e')

  // 1. Landing -> create room -> host page with code + QR + live socket
  await page.goto(BASE)
  await page.click('[data-testid=create-room]')
  await page.waitForURL(/\/host\/[A-Z0-9]{4}$/, { timeout: 10000 })
  const code = (await page.textContent('[data-testid=room-code]')).trim()
  const joinUrl = await page.textContent('[data-testid=join-url]')
  check(code.length === 4 && (await page.locator('[data-testid=room-qr]').count()) === 1 && joinUrl.endsWith(`/join/${code}`),
    'create room → host page with code + QR', `code=${code}`)
  check(await waitFor(async () => (await page.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open'), 'host socket connected')
  await shot('1-start-overlay.png')

  // 2. Guests add real songs and vote: Up next follows votes
  ann = guest('ann', code)
  bob = guest('bob', code)
  await sleep(800)
  ann.say('find daft punk get lucky')
  await sleep(1500)
  ann.say('find gorillaz feel good inc')
  await waitFor(async () => (await titles()).length === 2)
  bob.say('vote 2')
  const ordered = await waitFor(async () => { const t = await titles(); return t[0]?.startsWith('Feel Good Inc') ? t : null })
  check(ordered, 'queue follows votes', JSON.stringify(ordered ?? (await titles())))

  // 3. Start party -> top-voted song plays
  await page.click('[data-testid=start-party]')
  const first = await waitFor(async () => { const t = await nowTitle(); return t?.startsWith('Feel Good Inc') ? t : null })
  check(first, 'Start party plays the top-voted song', first ?? String(await nowTitle()))
  check(await waitFor(async () => (await page.locator('[data-testid=start-overlay]').count()) === 0, 3000), 'start overlay dismissed')
  const playingState = await waitFor(async () => (await page.evaluate(() => window.__djHost?.lastState())) === 1, 15000)
  check(playingState, 'player reports PLAYING')
  await shot('2-playing.png')

  // 4. Natural end of song (real ENDED event) -> next song by votes
  const duration = await page.evaluate(() => window.__djHost?.seekNearEnd(3))
  const second = await waitFor(async () => { const t = await nowTitle(); return t?.startsWith('Get Lucky') ? t : null }, 25000)
  check(second && bob.has(/now playing: Get Lucky/), 'song end (ENDED) advances to the next song', `seeked to ${Math.round(duration) - 3}s → ${second}`)

  // 5. Queue empty -> autoplay radio fills it
  const radio = await waitFor(async () => (await page.getByText('Autoplay', { exact: true }).count()) > 0, 20000)
  check(radio, 'empty queue → autoplay radio items appear')

  // 6. Unplayable video: real requests outrank autoplay, so it goes on top; skip into it
  ann.say('add xxxxxxxxxxx 200 Broken Song')
  check(await waitFor(async () => (await titles())[0]?.startsWith('Broken Song')), 'real request outranks autoplay')
  await page.click('[data-testid=ctl-skip]')
  const after = await waitFor(async () => { const t = await nowTitle(); return t && !t.startsWith('Broken') && !t.startsWith('Get Lucky') ? t : null }, 20000)
  const notified = await waitFor(async () => ann.has(/ERROR song_unplayable/), 5000)
  check(after && notified, 'unplayable video auto-skipped + adder notified', `now=${after ?? await nowTitle()}`)

  // 7. Lock (L key): adds blocked
  await page.keyboard.press('l')
  const badge = await waitFor(async () => (await page.getByText('Queue locked').count()) > 0, 5000)
  ann.say('find bruno mars treasure')
  check(badge && (await waitFor(async () => ann.has(/ERROR queue_locked/), 8000)), 'L locks the queue (guest add rejected)')
  await page.keyboard.press('l')

  // 8. Pause/resume reach guests
  await page.click('[data-testid=ctl-pause]')
  check(await waitFor(async () => bob.has(/\(paused\)/), 5000), 'pause reaches guests')
  await page.click('[data-testid=ctl-pause]')

  // 9. Clean stream
  await page.keyboard.press('h')
  check((await page.locator('[data-testid=host-controls]').count()) === 0, 'H hides controls (clean stream)')
  await shot('3-clean-stream.png')
  await page.keyboard.press('h')

  // 10. Refresh mid-song: alive, reconnected, same song, resumes or "Tap to resume"
  const before = await nowTitle()
  await page.reload()
  await page.waitForSelector('[data-testid=player]')
  await sleep(4500)
  const broken = await page.locator('[data-testid=crash-screen], [data-testid=end-screen]').count()
  const connOpen = (await page.getAttribute('[data-testid=conn-status]', 'data-status').catch(() => null)) === 'open'
  const lastHost = bob.tail(400).split('\n').filter((l) => l.includes('host connected')).at(-1) ?? ''
  const overlayText = (await page.locator('[data-testid=start-overlay]').count()) ? await page.textContent('[data-testid=start-overlay] h1') : null
  const started = await page.getAttribute('[data-testid=player]', 'data-started')
  if (broken || !connOpen || lastHost.includes('false')) fail('refresh: page alive + host reconnected', `broken=${broken} conn=${connOpen} ${lastHost}`)
  else if (overlayText && /paused by the browser/i.test(overlayText)) {
    ok('refresh mid-song → "Tap to resume"')
    await shot('4-tap-to-resume.png')
    await page.click('[data-testid=start-party]')
  } else check(started === 'true' && !overlayText, 'refresh mid-song → auto-resumed', `overlay=${overlayText}`)
  check((await nowTitle()) === before, 'same song after refresh', String(before))

  // 11. End party: everyone sees it, room deleted
  await page.click('[data-testid=ctl-end]')
  await page.click('[data-testid=confirm-dialog] button:last-child')
  const ended = await waitFor(async () => (await page.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'room_closed', 5000)
  const guestsClosed = await waitFor(async () => ann.has(/ROOM CLOSED/) && bob.has(/ROOM CLOSED/), 5000)
  check(ended && guestsClosed, 'End party closes the room for everyone')
  check((await fetch(`${BASE}/api/rooms/${code}`)).status === 404, 'room deleted (GET → 404)')
  await shot('5-ended.png')
} catch (e) {
  fail('unexpected exception', String(e).split('\n')[0])
} finally {
  const appErrors = consoleErrors.filter((e) => !/youtube|doubleclick|googlevideo|ERR_BLOCKED|favicon|Failed to load resource/i.test(e))
  check(appErrors.length === 0, 'no app console errors', appErrors.slice(0, 3).join(' | '))
  ann?.kill()
  bob?.kill()
  await browser.close()
  const failed = results.filter((r) => r[0] === 'FAIL').length
  console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}`)
  process.exit(failed ? 1 : 0)
}
