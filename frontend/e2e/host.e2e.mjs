// Automated Host-view acceptance test against the real local stack (run via scripts/e2e.sh).
//
// Drives the Host page in headless Chromium while two `wsclient` guests (ann, bob) add songs,
// vote, and watch what happens. Covers the manual Phase 4 checklist except what needs a human:
// ad-free Premium playback and how the stream looks on Discord.
//
// Env: BASE (default http://localhost:5173), WS_URL (default ws://localhost:8080/ws),
//      WSCLIENT (path to the wsclient binary), OUT (screenshot dir), CHROMIUM_PATH (optional).
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { BASE, OUT, appErrors, cliGuest, createRoom, findChromium, reporter, sleep, trackConsole, waitFor } from './lib.mjs'

const { ok, fail, check, finish } = reporter('Host view e2e')
const guest = cliGuest

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
const consoleErrors = []
trackConsole(page, consoleErrors)

const titles = () => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => `${e.dataset.title} (${e.dataset.votes})`))
const nowTitle = () => page.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => null)
const shot = (name) => page.screenshot({ path: join(OUT, name) })

let ann, bob
try {
  // 1. Landing -> create room -> host page with code + QR + live socket
  const code = await createRoom(page)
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
  const lastHost = bob.lines().join('\n').split('\n').filter((l) => l.includes('host connected')).at(-1) ?? ''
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
  const errs = appErrors(consoleErrors)
  check(errs.length === 0, 'no app console errors', errs.slice(0, 3).join(' | '))
  ann?.kill()
  bob?.kill()
  await browser.close()
  process.exit(finish() ? 1 : 0)
}
