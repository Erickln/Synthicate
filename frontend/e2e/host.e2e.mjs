// Automated Host-view acceptance test against the real local stack (run via scripts/e2e.sh).
//
// Single-room mode: /host starts the party by itself. Two `wsclient` guests (ann, bob) add songs,
// vote and watch. Covers everything except what needs a human: ad-free Premium playback and how
// the stream looks on Discord.
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { OUT, activeCode, appErrors, cliGuest, dragTo, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { fail, check, finish } = reporter('Host view e2e')
const guest = cliGuest

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
const consoleErrors = []
trackConsole(page, consoleErrors)

const rows = page.locator('[data-testid=queue-item]')
const titles = () => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => `${e.dataset.title} (${e.dataset.votes})`))
const nowTitle = () => page.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => null)
const hostTime = () => page.evaluate(() => window.__djHost?.currentTime() ?? -1)
const shot = (name) => page.screenshot({ path: join(OUT, name) })

let ann, bob
try {
  // 1. /host starts the party with no confirmation; the QR points at the base URL (no room code)
  const code = await startParty(page)
  const joinUrl = await page.textContent('[data-testid=join-url]')
  check(code && (await page.locator('[data-testid=room-qr]').count()) === 1 && /\/$/.test(joinUrl), '/host starts the party, QR points at the base URL', `room=${code} join=${joinUrl}`)
  check(await waitFor(async () => (await page.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open'), 'host socket connected')
  check((await page.locator('[data-testid=start-overlay]').count()) === 0, 'no "Start party" confirmation step')

  // 2. The first song plays by itself (sound unlocked with one click if the browser blocked it)
  ann = guest('ann', code)
  bob = guest('bob', code)
  await sleep(800)
  ann.say('find daft punk get lucky')
  const first = await waitFor(async () => { const t = await nowTitle(); return t?.startsWith('Get Lucky') ? t : null }, 20000)
  check(first, 'first song starts playing by itself', first ?? String(await nowTitle()))
  const banner = await waitFor(async () => (await page.locator('[data-testid=sound-banner]').count()) > 0, 4000)
  await unlockHostSound(page)
  check(await waitFor(async () => (await page.locator('[data-testid=sound-banner]').count()) === 0, 3000), 'sound banner (if shown) clears with one click', banner ? 'banner was shown' : 'sound allowed directly')
  check(await waitFor(async () => (await page.evaluate(() => window.__djHost?.lastState())) === 1, 15000), 'player reports PLAYING')
  await shot('1-host-playing.png')

  // 3. Autoplay keeps a buffer of about 10 songs
  check(await waitFor(async () => (await rows.count()) >= 9, 25000), 'autoplay keeps ~10 songs queued', `${await rows.count()} queued`)
  check((await page.locator('[data-testid=queue-item] [data-testid=kind-badge]').count()) > 0, 'queue rows are labeled Song/Video')

  // 4. Real requests outrank autoplay and follow votes
  ann.say('find gorillaz feel good inc')
  await sleep(1500)
  bob.say('find pharrell happy')
  await waitFor(async () => (await rows.nth(1).getAttribute('data-autoplay')) === 'false', 15000)
  // ann already had a song played, so bob's wins the tie; bob's vote lifts ann's Feel Good Inc.
  await waitFor(async () => bob.has(/\d\) Feel Good Inc/), 10000)
  const fgLine = bob.lines().filter((l) => /^\s+\d+\) /.test(l)).reverse().find((l) => /Feel Good Inc/.test(l))
  bob.say(`vote ${fgLine?.trim().split(')')[0] ?? 2}`)
  const ordered = await waitFor(async () => { const t = await titles(); return t[0]?.startsWith('Feel Good Inc') ? t : null })
  check(ordered, 'real requests outrank autoplay, ordered by votes', JSON.stringify((ordered ?? (await titles())).slice(0, 2)))

  // 5. Natural end of song (real ENDED event) -> next song by votes
  const duration = await page.evaluate(() => window.__djHost?.seekNearEnd(3))
  const second = await waitFor(async () => { const t = await nowTitle(); return t?.startsWith('Feel Good Inc') ? t : null }, 25000)
  check(second && bob.has(/now playing: Feel Good Inc/), 'song end (ENDED) advances to the next song', `seeked to ${Math.round(duration) - 3}s`)

  // 6. Unplayable video: drag it to the top (pinned), skip into it -> auto-skipped, adder notified
  ann.say('add xxxxxxxxxxx 200 Broken Song')
  const broken = await waitFor(async () => { const i = (await titles()).findIndex((t) => t.startsWith('Broken Song')); return i >= 0 ? i + 1 : null }, 10000)
  await dragTo(page, rows.nth((broken ?? 1) - 1).locator('[data-testid=drag-handle]'), rows.first())
  const pinned = await waitFor(async () => (await rows.first().getAttribute('data-title')) === 'Broken Song' && (await rows.first().getAttribute('data-pinned')) === 'true')
  check(pinned && (await waitFor(async () => bob.has(/Broken Song.*pinned/), 5000)), 'drag to top pins the song (guests see it pinned)')
  await page.click('[data-testid=ctl-skip]')
  const after = await waitFor(async () => { const t = await nowTitle(); return t && !t.startsWith('Broken') && !t.startsWith('Feel Good') ? t : null }, 20000)
  check(after && (await waitFor(async () => ann.has(/ERROR song_unplayable/), 5000)), 'unplayable video auto-skipped + adder notified', `now=${after ?? await nowTitle()}`)

  // 7. Pin holds against a new real request; unpin returns to vote order
  const pinTitle = await rows.nth(4).getAttribute('data-title')
  await dragTo(page, rows.nth(4).locator('[data-testid=drag-handle]'), rows.first())
  check(await waitFor(async () => (await rows.first().getAttribute('data-title')) === pinTitle), 'drag an autoplay song to the top', pinTitle ?? '')
  ann.say('find michael jackson billie jean')
  check(await waitFor(async () => (await rows.first().getAttribute('data-title')) === pinTitle && (await rows.nth(1).getAttribute('data-autoplay')) === 'false', 15000), 'pinned song holds its slot above a new real request')
  await rows.first().locator('[data-testid=unpin]').click()
  check(await waitFor(async () => (await page.locator('[data-testid=queue-item][data-pinned=true]').count()) === 0), 'unpin returns the song to vote order')

  // 8. Host adds a song from the drawer (A key) -> "Host pick"; results are labeled Song/Video
  await page.keyboard.press('a')
  await page.waitForSelector('[data-testid=add-song-drawer]')
  await page.fill('[data-testid=add-song-drawer] [data-testid=search-input]', 'daft punk around the world')
  await waitFor(async () => (await page.getAttribute('[data-testid=add-song-drawer] [data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const kinds = await page.$$eval('[data-testid=add-song-drawer] [data-testid=search-result]', (els) => els.map((e) => e.dataset.kind))
  check(kinds.length > 0 && kinds.every((k) => k === 'song' || k === 'video'), 'every search result is labeled Song or Video', `${kinds.filter((k) => k === 'song').length} songs, ${kinds.filter((k) => k === 'video').length} videos`)
  await page.screenshot({ path: join(OUT, '3-add-drawer.png') })
  await page.locator('[data-testid=add-song-drawer] [data-testid=search-result][data-kind=song]').first().locator('[data-testid=result-action]').click()
  const picked = await waitFor(async () => (await page.locator('[data-testid=queue-item][data-by-host=true]').count()) > 0)
  await page.keyboard.press('Escape')
  check(picked && (await waitFor(async () => bob.has(/host pick/), 5000)), 'host adds a song from the drawer ("Host pick" for guests)')

  // 9. Songs-per-person limit, lock, pause
  await page.selectOption('[data-testid=ctl-song-limit]', '1')
  ann.say('find bruno mars uptown funk')
  check(await waitFor(async () => ann.has(/ERROR cap_reached/), 10000), 'limit 1 blocks a guest who already has 1 waiting')
  await page.selectOption('[data-testid=ctl-song-limit]', '0')
  await page.keyboard.press('l')
  ann.say('find bruno mars treasure')
  check(await waitFor(async () => ann.has(/ERROR queue_locked/), 10000), 'L locks the queue (guest add rejected)')
  await page.keyboard.press('l')
  await page.click('[data-testid=ctl-pause]')
  check(await waitFor(async () => bob.has(/\(paused\)/), 5000), 'pause reaches guests')
  await page.click('[data-testid=ctl-pause]')

  // 10. QR toggle and clean stream
  await page.keyboard.press('q')
  const qrHidden = await waitFor(async () => (await page.locator('[data-testid=join-panel]').count()) === 0, 2000)
  await page.keyboard.press('q')
  check(qrHidden && (await waitFor(async () => (await page.locator('[data-testid=join-panel]').count()) === 1, 2000)), 'Q shows/hides the QR code')
  await page.keyboard.press('h')
  check((await page.locator('[data-testid=host-controls]').count()) === 0, 'H hides controls (clean stream)')
  await shot('4-clean-stream.png')
  await page.keyboard.press('h')

  // 11. Refresh mid-song: same party, same song, resumes at the server's position (not from 0)
  await waitFor(async () => (await hostTime()) > 8, 15000)
  const before = { title: await nowTitle(), t: await hostTime() }
  await page.reload()
  await page.waitForSelector('[data-testid=host-page]')
  await waitFor(async () => (await page.evaluate(() => window.__djHost?.lastState())) === 1 || (await page.locator('[data-testid=sound-banner]').count()) > 0, 10000)
  await unlockHostSound(page)
  const resumedAt = await waitFor(async () => { const t = await hostTime(); return t > 0 ? t : null }, 10000)
  check((await activeCode()) === code && (await nowTitle()) === before.title, 'refresh keeps the same party and song', before.title ?? '')
  check((resumedAt ?? 0) >= before.t - 2, 'refresh resumes at the server position', `before=${before.t.toFixed(1)}s after=${resumedAt?.toFixed(1)}s`)

  // 12. End party -> everyone sees it; "Start a new party" creates a new one
  await page.click('[data-testid=ctl-end]')
  await page.click('[data-testid=confirm-dialog] button:last-child')
  const ended = await waitFor(async () => (await page.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'room_closed', 5000)
  check(ended && (await waitFor(async () => ann.has(/ROOM CLOSED/) && bob.has(/ROOM CLOSED/), 5000)), 'End party closes it for everyone')
  await page.click('[data-testid=host-restart]')
  await page.waitForSelector('[data-testid=host-page]')
  const next = await activeCode()
  check(next && next !== code, '"Start a new party" starts a fresh party', `${code} -> ${next}`)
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
