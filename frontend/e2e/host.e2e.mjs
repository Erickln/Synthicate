// Automated Host-view acceptance test against the real local stack (run via scripts/e2e.sh).
//
// Single-room mode: /host starts the party by itself. Two `wsclient` guests (ann, bob) add songs,
// vote and watch. Covers everything except what needs a human: ad-free Premium playback and how
// the stream looks on Discord.
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import http from 'node:http'
import { BASE, OUT, activeCode, adminClick as adminClickOn, appErrors, closeOverlays as closeAll, openAdmin, cliGuest, dragTo, findChromium, reporter, sleep, startParty, openPeople, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { fail, check, finish } = reporter('Host view e2e')
const guest = cliGuest

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 }, permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
const consoleErrors = []
trackConsole(page, consoleErrors)

const rows = page.locator('[data-testid=queue-item]')
const titles = () => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => `${e.dataset.title} (${e.dataset.votes})`))
const nowTitle = () => page.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => null)
const hostTime = () => page.evaluate(() => window.__synHost?.currentTime() ?? -1)
const shot = (name) => page.screenshot({ path: join(OUT, name) })
const admin = () => openAdmin(page)
const adminClick = (testid) => adminClickOn(page, testid)
const closeOverlays = () => closeAll(page)

let ann, bob
try {
  // 1. /host starts the party with no confirmation; the QR is hidden until the host shows it
  const code = await startParty(page)
  if (!process.env.E2E_DEV) {
    // The production build is served with its security policy (scripts/e2e.sh default mode).
    const res = await fetch(`${BASE}/host`)
    const csp = res.headers.get('content-security-policy') ?? ''
    check(csp.includes("script-src 'self' www.youtube.com") && csp.includes("frame-ancestors 'none'") && res.headers.get('permissions-policy'), 'the app is served with its security policy (CSP, Permissions-Policy)', csp.slice(0, 60))
    // fetch() can't set Host; node:http can (a DNS-rebinding page's requests carry its own host name).
    const forged = await new Promise((resolve) => {
      const u = new URL(`${BASE}/api/health`)
      http.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode) }).on('error', () => resolve(null))
    })
    check(forged === 421, 'party mode refuses unknown host names (DNS rebinding)', String(forged))
    const csrf = await fetch(`${BASE}/api/session/host`, { method: 'POST', headers: { origin: 'https://evil.example' } })
    check(csrf.status === 403, 'party mode refuses cross-site posts (CSRF)', String(csrf.status))
  }
  check((await page.locator('[data-testid=join-panel]').count()) === 0, 'QR code is hidden by default')
  await page.keyboard.press('q')
  await page.waitForSelector('[data-testid=join-panel]')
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
  check(await waitFor(async () => (await page.evaluate(() => window.__synHost?.lastState())) === 1, 15000), 'player reports PLAYING')
  await shot('1-host-playing.png')

  // 2a. Volume slider at 0 mutes the host player (and isn't mistaken for blocked sound)
  await page.locator('[data-testid=volume-slider]').fill('0')
  const hostZero = await waitFor(async () => (await page.evaluate(() => window.__synHost?.muted())) === true, 5000)
  await sleep(4000) // longer than the sound check after a load
  check(hostZero && (await page.locator('[data-testid=sound-banner]').count()) === 0, 'host volume slider at 0 mutes (no "click for sound" banner)')
  await page.locator('[data-testid=volume-slider]').fill('100')
  check(await waitFor(async () => (await page.evaluate(() => window.__synHost?.muted())) === false, 5000), 'host slider back up unmutes')
  // − / + buttons move the volume in steps of 5 and show the level number.
  await page.click('[data-testid=volume-down]')
  await page.click('[data-testid=volume-down]')
  const down = await page.textContent('[data-testid=volume-value]')
  await page.click('[data-testid=volume-up]')
  await page.click('[data-testid=volume-up]')
  const up = await page.textContent('[data-testid=volume-value]')
  check(down === '90' && up === '100' && (await page.isDisabled('[data-testid=volume-up]')), 'volume − / + buttons step by 5 (+ disabled at 100)', `${down} -> ${up}`)
  await closeOverlays()

  // 2b. Copy public link (host only) puts the base URL on the clipboard
  await adminClick('ctl-copy-url')
  const copied = await waitFor(async () => (await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))).endsWith('/'), 3000)
  check(copied && (await page.getByText('Public link copied').count()) > 0, 'Copy public link copies the base URL', await page.evaluate(() => navigator.clipboard.readText().catch(() => '')))
  await closeOverlays()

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
  const duration = await page.evaluate(() => window.__synHost?.seekNearEnd(3))
  const second = await waitFor(async () => { const t = await nowTitle(); return t?.startsWith('Feel Good Inc') ? t : null }, 25000)
  check(second && bob.has(/now playing: Feel Good Inc/), 'song end (ENDED) advances to the next song', `seeked to ${Math.round(duration) - 3}s`)

  // 6. Unplayable video: drag it to the top (pinned), skip into it -> auto-skipped, adder notified
  ann.say('add xxxxxxxxxxx 200 Broken Song')
  const broken = await waitFor(async () => { const i = (await titles()).findIndex((t) => t.startsWith('Broken Song')); return i >= 0 ? i + 1 : null }, 10000)
  await dragTo(page, rows.nth((broken ?? 1) - 1).locator('[data-testid=drag-handle]'), rows.first())
  const pinned = await waitFor(async () => (await rows.first().getAttribute('data-title')) === 'Broken Song' && (await rows.first().getAttribute('data-pinned')) === 'true')
  check(pinned && (await waitFor(async () => bob.has(/Broken Song.*pinned/), 5000)), 'drag to top pins the song (guests see it pinned)')
  await adminClick('ctl-skip')
  await closeOverlays()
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

  // 8. Host adds a song from the guest-style search box (A focuses it) -> "Host pick"; results are labeled Song/Video
  await page.keyboard.press('a')
  check(await waitFor(async () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'host-search'), 2000), 'A focuses the host search box')
  await page.fill('[data-testid=host-search]', 'daft punk around the world')
  await waitFor(async () => (await page.getAttribute('[data-testid=host-search-results] [data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const kinds = await page.$$eval('[data-testid=host-search-results] [data-testid=search-result]', (els) => els.map((e) => e.dataset.kind))
  check(kinds.length > 0 && kinds.every((k) => k === 'song' || k === 'video'), 'every search result is labeled Song or Video', `${kinds.filter((k) => k === 'song').length} songs, ${kinds.filter((k) => k === 'video').length} videos`)
  await page.screenshot({ path: join(OUT, '3-host-search.png') })
  await page.locator('[data-testid=host-search-results] [data-testid=search-result][data-kind=song]').first().locator('[data-testid=result-action]').click()
  const picked = await waitFor(async () => (await page.locator('[data-testid=queue-item][data-by-host=true]').count()) > 0)
  await page.keyboard.press('Escape')
  check(picked && (await waitFor(async () => bob.has(/host pick/), 5000)), 'host adds a song from the search box ("Host pick" for guests)')
  check((await page.locator('[data-testid=host-search-results]').count()) === 0, 'Escape closes the host search results')

  // 8b. Accept music videos off: video results can't be added (host drawer shows "Videos off")
  // The checkbox reflects the server's setting, so click and wait for the echo.
  await adminClick('ctl-accept-videos')
  await waitFor(async () => !(await page.isChecked('[data-testid=ctl-accept-videos]')), 3000)
  await closeOverlays()
  await page.fill('[data-testid=host-search]', 'daft punk get lucky official video')
  await waitFor(async () => (await page.getAttribute('[data-testid=host-search-results] [data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const videoStates = await page.$$eval('[data-testid=host-search-results] [data-testid=search-result][data-kind=video] [data-testid=result-action]', (els) => els.map((e) => e.dataset.state))
  check(videoStates.length > 0 && videoStates.every((s) => s === 'videos-off'), 'videos off: video results are disabled', `${videoStates.length} videos`)
  await page.keyboard.press('Escape')
  await adminClick('ctl-accept-videos')
  await waitFor(async () => page.isChecked('[data-testid=ctl-accept-videos]'), 3000)
  await closeOverlays()

  // 8c. People list + moderator (granted from the list, used from the CLI)
  await openPeople(page)
  check(Number(await page.getAttribute('[data-testid=people-list]', 'data-count')) >= 3, 'people panel shows the live count')
  const people = page.locator('[data-testid=person]')
  check(await waitFor(async () => (await people.count()) >= 3, 5000), 'people list shows everyone connected', `${await people.count()} people`)
  const annRow = page.locator('[data-testid=person]').filter({ hasText: 'ann' })
  await annRow.locator('[data-testid=set-mod]').click()
  check(await waitFor(async () => ann.has(/ROLE moderator/), 5000) && (await waitFor(async () => (await annRow.getAttribute('data-role')) === 'moderator', 3000)), 'host makes a guest moderator from the people list')
  ann.say('pause')
  check(await waitFor(async () => (await page.evaluate(() => window.__synHost?.lastState())) === 2, 8000), 'moderator pause: the host player follows')
  ann.say('resume')
  check(await waitFor(async () => (await page.evaluate(() => window.__synHost?.lastState())) === 1, 8000), 'moderator resume: the host player follows')
  await waitFor(async () => (await hostTime()) > 6, 15000)
  ann.say('restart')
  check(await waitFor(async () => { const t = await hostTime(); return t >= 0 && t < 4 }, 8000), 'moderator restart: the song starts over on the host')
  ann.say('clear')
  check(await waitFor(async () => ann.has(/ERROR not_allowed/), 5000), 'moderator cannot clear the queue (host only)')
  await annRow.locator('[data-testid=set-mod]').click()
  check(await waitFor(async () => ann.has(/ROLE guest/), 5000), 'host revokes the moderator role')
  await closeOverlays()
  await waitFor(async () => (await hostTime()) > 6, 15000)
  await adminClick('ctl-restart')
  check(await waitFor(async () => { const t = await hostTime(); return t >= 0 && t < 4 }, 8000), 'host Restart button starts the song over')

  // 9. Songs-per-person limit, lock, pause
  await admin()
  await page.selectOption('[data-testid=ctl-song-limit]', '1')
  ann.say('find bruno mars uptown funk')
  check(await waitFor(async () => ann.has(/ERROR cap_reached/), 10000), 'limit 1 blocks a guest who already has 1 waiting')
  await page.selectOption('[data-testid=ctl-song-limit]', '0')
  await closeOverlays()
  await page.keyboard.press('l')
  ann.say('find bruno mars treasure')
  check(await waitFor(async () => ann.has(/ERROR queue_locked/), 10000), 'L locks the queue (guest add rejected)')
  await page.keyboard.press('l')
  await adminClick('ctl-pause')
  check(await waitFor(async () => bob.has(/\(paused\)/), 5000), 'pause reaches guests')
  await page.click('[data-testid=ctl-pause]')
  await closeOverlays()

  // 10. QR toggle and clean stream
  await page.keyboard.press('q')
  const qrHidden = await waitFor(async () => (await page.locator('[data-testid=join-panel]').count()) === 0, 2000)
  await page.keyboard.press('q')
  check(qrHidden && (await waitFor(async () => (await page.locator('[data-testid=join-panel]').count()) === 1, 2000)), 'Q shows/hides the QR code')
  await page.keyboard.press('h')
  check((await page.locator('[data-testid=host-toolbar]').count()) === 0 && (await page.locator('[data-testid=drag-handle]').count()) === 0, 'H hides the toolbar and row buttons (clean stream)')
  await shot('4-clean-stream.png')
  await page.keyboard.press('h')

  // 11. Refresh mid-song: same party, same song, resumes at the server's position (not from 0)
  await waitFor(async () => (await hostTime()) > 8, 15000)
  const before = { title: await nowTitle(), t: await hostTime() }
  await page.reload()
  await page.waitForSelector('[data-testid=host-page]')
  await waitFor(async () => (await page.evaluate(() => window.__synHost?.lastState())) === 1 || (await page.locator('[data-testid=sound-banner]').count()) > 0, 10000)
  await unlockHostSound(page)
  const resumedAt = await waitFor(async () => { const t = await hostTime(); return t > 0 ? t : null }, 10000)
  check((await activeCode()) === code && (await nowTitle()) === before.title, 'refresh keeps the same party and song', before.title ?? '')
  check((resumedAt ?? 0) >= before.t - 2, 'refresh resumes at the server position', `before=${before.t.toFixed(1)}s after=${resumedAt?.toFixed(1)}s`)

  // 11b. Playlist import (host only, controls panel): a public YouTube Music playlist lands in the queue
  const before11b = await rows.count()
  await admin()
  await page.fill('[data-testid=host-search]', 'https://music.youtube.com/playlist?list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i')
  await page.click('[data-testid=import-submit]')
  const imported = await waitFor(async () => (await page.getByText(/Added \d+ songs from/).count()) > 0, 40000)
  const toastText = imported ? await page.getByText(/Added \d+ songs from/).first().textContent() : ''
  await closeOverlays()
  const after11b = await waitFor(async () => { const n = await rows.count(); return n >= before11b + 40 ? n : null }, 10000)
  check(imported && after11b, 'host imports a YouTube Music playlist', `${toastText} · queue ${before11b} -> ${await rows.count()}`)
  await shot('5-imported.png')

  // 11b'. Vote-first priority: imports start at 0 votes and the importer (host) can't vote them;
  // order is votes, then tier (requests/imports before autoplay).
  const snapshot = () => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => ({
    title: e.dataset.title, votes: Number(e.dataset.votes), imported: e.dataset.imported === 'true', autoplay: e.dataset.autoplay === 'true',
    pinned: e.dataset.pinned === 'true', dim: e.dataset.dim === 'true', voted: e.dataset.voted === 'true',
  })))
  let q = await snapshot()
  const imports = q.filter((r) => r.imported)
  check(imports.length > 40 && imports.every((r) => r.votes === 0), 'imports start at 0 votes', `${imports.length} imports`)
  const sortedOk = (rows) => rows.filter((r) => !r.pinned).every((r, i, a) => i === 0 || a[i - 1].votes > r.votes || (a[i - 1].votes === r.votes && (!a[i - 1].autoplay || r.autoplay)))
  check(sortedOk(q), 'queue is ordered by votes, then requests/imports before autoplay')
  // A guest votes for the last import: it jumps above every 0-vote song.
  const target = imports[imports.length - 1].title
  await waitFor(async () => bob.lines().some((l) => /^\s+\d+\) /.test(l) && l.includes(target)), 5000)
  const line = bob.lines().filter((l) => /^\s+\d+\) /.test(l)).reverse().find((l) => l.includes(target))
  bob.say(`vote ${line?.trim().split(')')[0]}`)
  const jumped = await waitFor(async () => {
    const rows = await snapshot()
    const i = rows.findIndex((r) => r.title === target)
    const firstZero = rows.findIndex((r) => r.votes === 0 && !r.pinned)
    return i >= 0 && rows[i].votes === 1 && i < firstZero ? i + 1 : null
  }, 8000)
  check(jumped, 'a guest\'s vote lifts an import above every 0-vote song', `${target} -> #${jumped}`)
  // The host (who imported them) can vote for an import too.
  const own = imports[imports.length - 2].title
  await page.locator(`[data-testid=queue-item][data-title="${own.replace(/"/g, '\\"')}"] [data-testid=vote-button]`).click()
  const hostVoted = await waitFor(async () => {
    const rows = await snapshot()
    const i = rows.findIndex((r) => r.title === own)
    const firstZero = rows.findIndex((r) => r.votes === 0 && !r.pinned)
    return i >= 0 && rows[i].votes === 1 && rows[i].voted && i < firstZero ? i + 1 : null
  }, 8000)
  check(hostVoted, 'the host can vote for a song they imported', `${own} -> #${hostVoted}`)
  // The host upvotes an autoplay song: it passes the 0-vote imports and is no longer dimmed.
  q = await snapshot()
  const auto = q.find((r) => r.autoplay && r.votes === 0)
  if (auto) {
    await page.locator(`[data-testid=queue-item][data-title="${auto.title.replace(/"/g, '\\"')}"] [data-testid=vote-button]`).click()
    const passed = await waitFor(async () => {
      const rows = await snapshot()
      const i = rows.findIndex((r) => r.title === auto.title)
      const firstZeroImport = rows.findIndex((r) => r.imported && r.votes === 0)
      return i >= 0 && rows[i].votes === 1 && !rows[i].dim && i < firstZeroImport ? i + 1 : null
    }, 8000)
    check(passed, 'an upvoted autoplay song passes 0-vote imports and loses the dim', `${auto.title} -> #${passed}`)
  } else {
    fail('an upvoted autoplay song passes 0-vote imports and loses the dim', 'no autoplay row in the queue')
  }
  check(sortedOk(await snapshot()), 'order still votes → tier after the votes')

  // 11b''. A song link (music.youtube.com/watch?v=…) imports that song's mix, also at 0 votes
  const importsBefore = (await snapshot()).filter((r) => r.imported).length
  await page.fill('[data-testid=host-search]', 'https://music.youtube.com/watch?v=8wO83R4vsXk')
  check((await page.locator('[data-testid=host-search-results]').count()) === 0 && (await page.locator('[data-testid=import-submit]').count()) === 1, 'a pasted link shows Import (not search results)')
  await page.click('[data-testid=import-submit]')
  const mixToast = await waitFor(async () => (await page.getByText(/Added \d+ songs? from “Mix – /).count()) > 0, 40000)
  const mixText = mixToast ? await page.getByText(/Added \d+ songs? from “Mix – /).first().textContent() : ''
  await closeOverlays()
  const afterMix = await waitFor(async () => { const rows = await snapshot(); const imp = rows.filter((r) => r.imported); return imp.length > importsBefore ? imp.length : null }, 10000)
  check(mixToast && afterMix, 'a song link imports that song\'s mix', `${mixText} · imports ${importsBefore} -> ${afterMix}`)

  // 11c. Clear queue (host only, with confirmation): empty, autoplay waits for the next song
  await adminClick('ctl-clear')
  await page.click('[data-testid=confirm-dialog] button:last-child')
  const cleared = await waitFor(async () => (await rows.count()) === 0, 5000)
  await sleep(2500)
  const stayedEmpty = (await rows.count()) === 0
  check(cleared && stayedEmpty, 'Clear queue empties it, and autoplay holds')
  await adminClick('ctl-skip')
  await closeOverlays()
  check(await waitFor(async () => (await rows.count()) > 0, 25000), 'autoplay comes back after the next song')

  // 12. End party -> everyone sees it; "Start a new party" creates a new one
  await adminClick('ctl-end')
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
