// Automated Guest-view acceptance test (run via scripts/e2e.sh).
//
// Single-room mode: guests open the base URL and join the running party with no code. They listen
// on their own device by default, in sync with the host. Browser contexts: the Host (desktop), two
// guests on phone viewports (ann, bob), a desktop guest, plus a CLI guest (carl).
import { chromium, devices } from 'playwright-core'
import { join } from 'node:path'
import { BASE, OUT, activeCode, adminClick, appErrors, closeOverlays, openAdmin, openPeople, cliGuest, dragTo, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { ok, fail, check, finish } = reporter('Guest view e2e')
const phone = { ...devices['iPhone 13'] }
delete phone.defaultBrowserType

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []
const sentFrames = [] // every WebSocket frame guests send (volume must never be among them)
const newPage = async (opts, { watchWs = false } = {}) => {
  const ctx = await browser.newContext(opts)
  // The first-song tutorial is covered by extras.e2e.mjs; here its bubble would only get in the way.
  await ctx.addInitScript(() => localStorage.setItem('syn.tutorial.addSong', 'done'))
  const page = await ctx.newPage()
  trackConsole(page, errors)
  if (watchWs) page.on('websocket', (ws) => ws.on('framesent', (f) => sentFrames.push(String(f.payload))))
  return page
}

// ---- page helpers ----
const queueOf = (page) =>
  page.$$eval('[data-testid=guest-queue-item]', (els) =>
    els.map((e) => ({ title: e.dataset.title, votes: Number(e.dataset.votes), voted: e.dataset.voted === 'true', mine: e.dataset.mine === 'true' })),
  )
const hostQueue = (page) => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => ({ title: e.dataset.title, votes: Number(e.dataset.votes) })))
const itemIn = async (page, title) => (await queueOf(page)).find((i) => i.title === title)
const hostNow = (host) => host.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => null)
const guestNow = (page) => page.locator('[data-testid=guest-now-title]').textContent({ timeout: 500 }).catch(() => null)
const listenStatus = (page) => page.getAttribute('[data-testid=listen-player]', 'data-status').catch(() => null)
const guestTime = (page) => page.evaluate(() => window.__synGuest?.currentTime() ?? -1)
const hostTime = (host) => host.evaluate(() => window.__synHost?.currentTime() ?? -1)

async function joinAs(page, nick) {
  await page.goto(`${BASE}/`)
  await page.waitForSelector('[data-testid=nickname-prompt]')
  await page.fill('[data-testid=nickname-input]', nick)
  await page.click('[data-testid=nickname-save]') // also the user gesture that allows sound
  await page.waitForSelector('[data-testid=guest-page]', { timeout: 15000 })
  return waitFor(async () => (await page.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open')
}

/** Guest listening: if the browser blocked sound, tap once (like a real guest would). */
async function ensureListening(page) {
  const s = await waitFor(async () => { const v = await listenStatus(page); return v === 'playing' || v === 'blocked' ? v : null }, 15000)
  if (s === 'blocked') await page.click('[data-testid=tap-to-listen]')
  return waitFor(async () => (await listenStatus(page)) === 'playing', 10000)
}

/** Seconds between a guest's player and the host's (sampled close together). */
async function drift(host, page) {
  const [h, g] = await Promise.all([hostTime(host), guestTime(page)])
  return Math.abs(h - g)
}

/**
 * Sync must converge: two consecutive samples (2 s apart) within the tolerance, within ~12 s.
 * A host buffering hiccup briefly lets guests run ahead (the timeline keeps moving) until the host
 * reports again; a real, persistent drift never passes. Returns the last measured drift.
 */
async function settledDrift(host, page, tolerance = 2.5) {
  let streak = 0
  let last = Infinity
  for (let i = 0; i < 6 && streak < 2; i++) {
    last = await drift(host, page)
    streak = last < tolerance ? streak + 1 : 0
    if (streak < 2) await sleep(2000)
  }
  return streak >= 2 ? last : Infinity
}

async function search(page, q) {
  await page.fill('[data-testid=search-input]', q)
  await waitFor(async () => (await page.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const first = page.locator('[data-testid=search-result][data-kind=song]').first()
  return { title: await first.getAttribute('data-title'), state: await first.locator('[data-testid=result-action]').getAttribute('data-state') }
}
const firstAction = (page) => page.locator('[data-testid=search-result][data-kind=song]').first().locator('[data-testid=result-action]')
const clearSearch = (page) => page.click('[data-testid=search-clear]')
const voteButton = (page, title) => page.locator(`[data-testid=guest-queue-item][data-title="${title.replace(/"/g, '\\"')}"] [data-testid=vote-button]`)

let carl
try {
  // 1. Before any party: guests wait, then join automatically when the host starts one
  const ann = await newPage(phone, { watchWs: true })
  await ann.goto(`${BASE}/`)
  await ann.fill('[data-testid=nickname-input]', 'ann')
  await ann.click('[data-testid=nickname-save]')
  const waiting = await waitFor(async () => (await ann.locator('[data-testid=waiting-screen]').count()) === 1, 5000)
  const host = await newPage({ viewport: { width: 1920, height: 1080 } })
  const code = await startParty(host)
  const joined = await waitFor(async () => (await ann.getAttribute('[data-testid=guest-page]', 'data-room').catch(() => null)) === code, 10000)
  check(waiting && joined, 'no party yet: guest waits, then joins automatically (no room code)', code ?? '')

  const bob = await newPage(phone)
  check(await joinAs(bob, 'bob'), 'second phone joins from the base URL')
  check((await ann.locator('[data-testid=listen-player]').count()) === 1 && (await ann.locator('[data-testid=listen-toggle]').count()) === 0, 'every guest listens on their own device (no opt-out button)')

  // 2. Search results are labeled; adding the first song starts the party's music
  await search(ann, 'daft punk get lucky')
  const kinds = await ann.$$eval('[data-testid=search-result]', (els) => els.map((e) => e.dataset.kind))
  check(kinds.length > 0 && kinds.every((k) => k === 'song' || k === 'video'), 'search results are labeled Song/Video', `${kinds.filter((k) => k === 'video').length} videos`)
  const r1 = await search(ann, 'daft punk get lucky')
  await firstAction(ann).click()
  await clearSearch(ann)
  const playing = await waitFor(async () => (await hostNow(host))?.startsWith('Get Lucky'), 20000)
  await unlockHostSound(host)
  check(playing, 'first song plays on the host by itself')

  // 3. Both guests play it on their own device, in sync with the host
  check((await ensureListening(ann)) && (await ensureListening(bob)), 'both guests play the song on their own device')
  const dA = await settledDrift(host, ann)
  const dB = await settledDrift(host, bob)
  check(dA < 2.5 && dB < 2.5, 'guest players stay in sync with the host (< 2.5 s)', `ann ${dA.toFixed(2)}s, bob ${dB.toFixed(2)}s`)
  await ann.screenshot({ path: join(OUT, 'guest-phone-listening.png') })

  // 4. Host pause/resume reaches every guest player
  await adminClick(host, 'ctl-pause')
  check(await waitFor(async () => (await listenStatus(ann)) === 'paused' && (await listenStatus(bob)) === 'paused', 8000), 'host pause pauses guest players')
  await host.click('[data-testid=ctl-pause]')
  await closeOverlays(host)
  check(await waitFor(async () => (await listenStatus(ann)) === 'playing' && (await listenStatus(bob)) === 'playing', 10000), 'host resume resumes guest players')
  const dP = await settledDrift(host, ann)
  check(dP < 2.5, 'still in sync after pause/resume', `${dP.toFixed(2)}s`)

  // 5. Local volume: only this device, never sent over the WebSocket. The slider at 0 really mutes.
  await ann.locator('[data-testid=volume-slider]').fill('0')
  const zeroMuted = await waitFor(async () => (await ann.evaluate(() => window.__synGuest?.muted())) === true, 5000)
  check(zeroMuted && (await listenStatus(ann)) === 'playing', 'volume slider at 0 mutes the guest player (still playing in sync)')
  await ann.locator('[data-testid=volume-slider]').fill('25')
  check(await waitFor(async () => (await ann.evaluate(() => window.__synGuest?.muted())) === false, 5000), 'raising the slider from 0 unmutes')
  const annVol = await waitFor(async () => { const v = await ann.evaluate(() => window.__synGuest?.volume()); return v === 25 ? v : null }, 5000)
  const bobVol = await bob.evaluate(() => window.__synGuest?.volume())
  // Inspect message types and payload keys (not free text such as song titles).
  const keysOf = (v) => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : [])
  const leaked = sentFrames.find((f) => {
    try {
      const m = JSON.parse(f)
      return /volume/i.test(m.type) || keysOf(m.payload).some((k) => /^(volume|level|muted)$/i.test(k))
    } catch {
      return false
    }
  })
  check(annVol === 25 && bobVol !== 25 && !leaked, 'volume is per device and never sent to the server', `ann=${annVol} bob=${bobVol} frames=${sentFrames.length}${leaked ? ` LEAK: ${leaked.slice(0, 120)}` : ''}`)

  // 6. A guest's playback failure is silent and local: everyone else keeps going
  const hostSongBefore = await hostNow(host)
  await ann.evaluate(() => window.__synGuest?.simulateError())
  await sleep(3000)
  const statusLine = await ann.textContent('[data-testid=listen-status]').catch(() => '')
  const toasts = await ann.locator('[aria-live=polite] button').count()
  const othersFine = (await hostNow(host)) === hostSongBefore && (await host.evaluate(() => window.__synHost?.lastState())) === 1 && (await listenStatus(bob)) === 'playing'
  check(/can.t play/i.test(statusLine) && toasts === 0 && othersFine, 'guest playback failure: quiet status line only, host and other guests unaffected', statusLine)

  // 7. Song change: guests follow the host to the next song (and the failed guest recovers)
  check(await waitFor(async () => (await host.locator('[data-testid=queue-item]').count()) >= 9, 25000), 'autoplay keeps ~10 songs queued')
  // Real browsers: YouTube's player remembers its own volume/mute and re-applies it when a new
  // video loads. Simulate that on both phones (ann chose 25, bob never touched his: 100).
  await ann.evaluate(() => window.__synGuest?.setRawVolume(100, true))
  await bob.evaluate(() => window.__synGuest?.setRawVolume(60, true))
  await host.evaluate(() => window.__synHost?.seekNearEnd(3))
  const nextTitle = await waitFor(async () => { const t = await hostNow(host); return t && t !== hostSongBefore ? t : null }, 25000)
  const followed = await waitFor(async () => (await guestNow(ann)) === nextTitle && (await guestNow(bob)) === nextTitle, 10000)
  const recovered = await ensureListening(ann)
  const dN = await settledDrift(host, ann)
  check(followed && recovered && dN < 2.5, 'guests follow the host to the next song in sync; failed guest recovers', `${nextTitle} · ${dN.toFixed(2)}s`)
  const volAfter = await waitFor(async () => {
    const [av, am, bv, bm] = await Promise.all([
      ann.evaluate(() => window.__synGuest?.volume()), ann.evaluate(() => window.__synGuest?.muted()),
      bob.evaluate(() => window.__synGuest?.volume()), bob.evaluate(() => window.__synGuest?.muted()),
    ])
    return av === 25 && !am && bv === 100 && !bm ? `ann=${av} bob=${bv}` : null
  }, 8000)
  check(volAfter, "new song keeps each guest's own volume (not YouTube's remembered one)", String(volAfter))

  // 7b. Skipping (not just a natural end) also starts the new song on every guest
  const beforeSkip = await hostNow(host)
  await adminClick(host, 'ctl-skip')
  await closeOverlays(host)
  const skipTitle = await waitFor(async () => { const t = await hostNow(host); return t && t !== beforeSkip ? t : null }, 15000)
  const skipFollowed = await waitFor(async () => (await guestNow(ann)) === skipTitle && (await guestNow(bob)) === skipTitle, 10000)
  const skipPlaying = (await ensureListening(ann)) && (await ensureListening(bob))
  const dS = await settledDrift(host, bob)
  check(skipFollowed && skipPlaying && dS < 2.5, 'after a skip, every guest plays the new song in sync', `${skipTitle} · ${dS.toFixed(2)}s`)
  const hostPlays = await waitFor(async () => (await host.evaluate(() => window.__synHost?.lastState())) === 1 && (await hostTime(host)) > 1, 10000)
  check(hostPlays, 'a skip never pauses the party (the host keeps playing the new song)', `host time ${(await hostTime(host)).toFixed(1)}s`)

  // 7c. Refresh keeps this device's volume (read from localStorage on mount and on each track)
  await ann.reload()
  await ann.waitForSelector('[data-testid=guest-page]')
  await ensureListening(ann)
  const sliderAfter = await ann.inputValue('[data-testid=volume-slider]')
  const playerVolAfter = await waitFor(async () => { const v = await ann.evaluate(() => window.__synGuest?.volume()); return v === 25 ? v : null }, 8000)
  check(sliderAfter === '25' && playerVolAfter === 25, 'page refresh keeps the volume (slider and player)', `slider=${sliderAfter} player=${playerVolAfter}`)

  // 8. A guest who had opted out before (old preference) still gets the player now
  await bob.evaluate(() => localStorage.setItem('syn.listen', '0'))
  await bob.reload()
  await bob.waitForSelector('[data-testid=guest-page]')
  check(await waitFor(async () => (await bob.locator('[data-testid=listen-player]').count()) === 1, 5000), 'an old "do not listen" choice no longer hides the player')

  // 8b. People list (everyone sees it) + a phone guest promoted to moderator
  await openPeople(bob)
  check(await waitFor(async () => Number(await bob.getAttribute('[data-testid=people-list]', 'data-count')) >= 3, 5000), 'guests see the people list under the queue', `${await bob.getAttribute('[data-testid=people-list]', 'data-count')} people`)
  check(await waitFor(async () => (await bob.locator('[data-testid=person]').count()) >= 3, 3000), 'the people list shows everyone')
  check((await bob.locator('[data-testid=set-mod]').count()) === 0, 'only the host gets promote buttons')
  await openPeople(host)
  const annRow = host.locator('[data-testid=person]').filter({ hasText: 'ann' })
  await annRow.locator('[data-testid=set-mod]').click()
  check(await waitFor(async () => (await ann.locator('[data-testid=controls-panel]').count()) === 1, 5000), 'promoted guest gets the moderator controls')
  check((await ann.getAttribute('[data-testid=controls-panel]', 'data-role')) === 'moderator', 'moderator controls sit under Now Playing')
  const hostOnlyControls = ['ctl-end', 'ctl-clear', 'ctl-qr', 'ctl-accept-videos', 'import-url', 'set-mod'] // (Copy link is in everyone's top row)
  const leakedControls = []
  for (const id of hostOnlyControls) if ((await ann.locator(`[data-testid=${id}]`).count()) > 0) leakedControls.push(id)
  check(leakedControls.length === 0, 'moderator has no host-only controls (end, clear, QR, videos, import, promote)', leakedControls.join(','))
  await ann.click('[data-testid=mod-pause]')
  check(await waitFor(async () => (await host.evaluate(() => window.__synHost?.lastState())) === 2 && (await listenStatus(ann)) === 'paused', 8000), 'moderator pause: host player and guest players pause')
  await ann.click('[data-testid=mod-pause]')
  check(await waitFor(async () => (await host.evaluate(() => window.__synHost?.lastState())) === 1, 8000), 'moderator resume: playback continues')
  await waitFor(async () => (await hostTime(host)) > 6, 15000)
  await ann.click('[data-testid=mod-restart]')
  const restarted = await waitFor(async () => { const t = await hostTime(host); return t >= 0 && t < 4 }, 8000)
  const annBack = await waitFor(async () => { const t = await guestTime(ann); return t >= 0 && t < 6 }, 8000)
  check(restarted && annBack, 'moderator restart: the song starts over for the host and guests')
  await ann.screenshot({ path: join(OUT, 'guest-mod-admin.png') })
  await closeOverlays(ann)
  const target = await ann.locator('[data-testid=guest-queue-item]').nth(2).getAttribute('data-title')
  await ann.locator('[data-testid=guest-queue-item]').nth(2).locator('[data-testid=mod-move-top]').click()
  check(await waitFor(async () => (await host.locator('[data-testid=queue-item]').first().getAttribute('data-title')) === target, 5000), 'moderator moves a song to the top (pinned)', target ?? '')
  await annRow.locator('[data-testid=set-mod]').click()
  check(await waitFor(async () => (await ann.locator('[data-testid=controls-panel]').count()) === 0, 5000), 'host revokes: the moderator controls disappear')
  await closeOverlays(host)

  // 8c. Accept music videos off (host): guests can't add video results
  await adminClick(host, 'ctl-accept-videos')
  await closeOverlays(host)
  await ann.fill('[data-testid=search-input]', 'daft punk get lucky official video')
  await waitFor(async () => (await ann.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const vStates = await ann.$$eval('[data-testid=search-result][data-kind=video] [data-testid=result-action]', (els) => els.map((e) => e.dataset.state))
  check(vStates.length > 0 && vStates.every((s) => s === 'videos-off'), 'videos off: guests see video results disabled', `${vStates.length} videos`)
  await clearSearch(ann)
  await adminClick(host, 'ctl-accept-videos')
  await closeOverlays(host)

  // 9. Queue: add-as-upvote and simultaneous votes from two phones
  await search(bob, 'daft punk get lucky') // already played/playing: pick another
  carl = cliGuest('carl', code)
  await sleep(500)
  carl.say('find bruno mars treasure')
  const carlSong = await waitFor(async () => (await queueOf(ann)).find((i) => /Treasure/.test(i.title) && !i.mine)?.title, 15000)
  check(carlSong, "third guest's song appears", carlSong ?? '')
  await clearSearch(bob)
  await Promise.all([voteButton(ann, carlSong).click(), voteButton(bob, carlSong).click()])
  check(await waitFor(async () => (await itemIn(ann, carlSong))?.votes === 3 && (await itemIn(bob, carlSong))?.votes === 3 && (await hostQueue(host)).find((i) => i.title === carlSong)?.votes === 3), 'simultaneous votes from two phones converge everywhere (3 votes)')
  await Promise.all([voteButton(ann, carlSong).click(), voteButton(bob, carlSong).click()])
  check(await waitFor(async () => (await itemIn(ann, carlSong))?.votes === 1 && (await itemIn(bob, carlSong))?.votes === 1), 'simultaneous un-votes converge (back to 1)')
  const rUp = await search(bob, 'bruno mars treasure')
  check(rUp.state === 'queued', 'a queued song shows "In queue · Vote" for another guest')
  await clearSearch(bob)
  void r1

  // 9b. Phase 20: remove your own song; vote a song off
  const row = (page, title) => page.locator(`[data-testid=guest-queue-item][data-title="${title.replace(/"/g, '\\"')}"]`)
  const own = await search(ann, 'arctic monkeys do i wanna know')
  if (own.state === 'add') await firstAction(ann).click()
  await clearSearch(ann)
  check(await waitFor(async () => (await row(ann, own.title).locator('[data-testid=remove-mine]').count()) === 1, 8000), 'a guest sees Remove on their own fresh song', own.title ?? '')
  check((await row(bob, own.title).locator('[data-testid=remove-mine]').count()) === 0 && (await row(bob, own.title).locator('[data-testid=vote-off]').count()) === 1, 'other guests get a remove vote instead')
  await row(ann, own.title).locator('[data-testid=remove-mine]').click()
  check(await waitFor(async () => (await row(bob, own.title).count()) === 0 && (await hostQueue(host)).every((i) => i.title !== own.title)), 'the adder removes their own song (gone everywhere)')
  await search(ann, 'arctic monkeys do i wanna know')
  if ((await firstAction(ann).getAttribute('data-state')) === 'add') await firstAction(ann).click()
  await clearSearch(ann)
  await waitFor(async () => (await row(bob, own.title).count()) === 1, 8000)
  await voteButton(bob, own.title).click()
  check(await waitFor(async () => (await row(ann, own.title).locator('[data-testid=remove-mine]').count()) === 0, 5000), "once someone else votes, the adder can't remove it")

  // Carl's song: people = host, ann, bob, carl, dave -> 4 besides carl -> 3 remove votes needed.
  const dave = cliGuest('dave', code)
  await waitFor(async () => Number(await bob.getAttribute('[data-testid=people-list]', 'data-count')) >= 5, 8000)
  await row(ann, carlSong).locator('[data-testid=vote-off]').click()
  check(await waitFor(async () => (await row(bob, carlSong).locator('[data-testid=vote-off]').getAttribute('data-remove-votes')) === '1' && (await row(bob, carlSong).locator('[data-testid=vote-off]').getAttribute('data-remove-needed')) === '3', 5000), 'a remove vote shows "Remove 1/3" to everyone', await row(bob, carlSong).locator('[data-testid=vote-off]').textContent())
  check(await waitFor(async () => (await host.locator(`[data-testid=queue-item][data-title="${carlSong}"] [data-testid=vote-off-count]`).count()) === 1, 5000), 'the host sees the remove votes on the row (read-only)')
  await row(bob, carlSong).locator('[data-testid=vote-off]').click()
  await waitFor(async () => (await row(ann, carlSong).locator('[data-testid=vote-off]').getAttribute('data-remove-votes')) === '2', 5000)
  const carlId = await row(ann, carlSong).getAttribute('data-item-id')
  dave.say(JSON.stringify({ type: 'toggle_remove_vote', payload: { itemId: carlId } }))
  check(await waitFor(async () => (await row(ann, carlSong).count()) === 0 && (await hostQueue(host)).every((i) => i.title !== carlSong), 8000), 'the third remove vote takes the song off the queue everywhere')
  check(await waitFor(async () => carl.has(/song_voted_off/), 5000), 'its adder is told it was voted off', carl.tail(2))
  await search(bob, 'bruno mars treasure')
  if ((await firstAction(bob).getAttribute('data-state')) === 'add') await firstAction(bob).click()
  check(await waitFor(async () => (await bob.getByText(/voted that song off/i).count()) > 0, 5000) && (await row(bob, carlSong).count()) === 0, "a voted-off song can't be added again right away")
  await clearSearch(bob)
  dave.kill()

  // 10. Song limit (default none), lock, host pick, pin badges
  // Songs unlikely to be in the radio buffer or already played by earlier steps.
  for (const q of ['tame impala the less i know the better', 'mgmt electric feel', 'phoenix lisztomania']) {
    await search(ann, q)
    if ((await firstAction(ann).getAttribute('data-state')) === 'add') await firstAction(ann).click()
    await sleep(800)
  }
  await clearSearch(ann)
  const mine = Number(await ann.getAttribute('[data-testid=pending-count]', 'data-count'))
  check(mine >= 3 && (await ann.getAttribute('[data-testid=pending-count]', 'data-limit')) === '0', 'no default song limit', `${mine} waiting`)
  await openAdmin(host)
  await host.selectOption('[data-testid=ctl-song-limit]', '2')
  const blocked = await search(ann, 'daft punk around the world')
  check(blocked.state === 'blocked-cap', 'host limit 2 blocks a guest over the limit', `state=${blocked.state}`)
  await host.selectOption('[data-testid=ctl-song-limit]', '0')
  await clearSearch(ann)
  await host.click('[data-testid=ctl-lock]')
  check(await waitFor(async () => (await bob.locator('[data-testid=banner-locked]').count()) === 1), 'lock: guests see the locked banner')
  await host.click('[data-testid=ctl-lock]')
  await closeOverlays(host)
  await host.fill('[data-testid=host-search]', 'the weeknd blinding lights')
  await waitFor(async () => (await host.getAttribute('[data-testid=host-search-results] [data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  await host.locator('[data-testid=host-search-results] [data-testid=search-result][data-kind=song]').first().locator('[data-testid=result-action]').click()
  await host.click('[data-testid=host-search-clear]')
  check(await waitFor(async () => (await ann.locator('[data-testid=guest-queue-item][data-by-host=true] [data-testid=badge-host-pick]').count()) === 1), 'guests see the "Host pick" badge')
  const hostRows = host.locator('[data-testid=queue-item]')
  const lastTitle = await hostRows.nth(4).getAttribute('data-title')
  await dragTo(host, hostRows.nth(4).locator('[data-testid=drag-handle]'), hostRows.first())
  check(await waitFor(async () => { const f = ann.locator('[data-testid=guest-queue-item]').first(); return (await f.getAttribute('data-title')) === lastTitle && (await f.locator('[data-testid=badge-pinned]').count()) === 1 }), 'guests see the dragged song first with "Pinned by host"')

  // 11. Host leaves and comes back (same party: /host takes over with a fresh token)
  const hostCtx = host.context()
  await host.close()
  check(await waitFor(async () => (await ann.locator('[data-testid=banner-host-away]').count()) === 1, 8000), 'host away: guests see the disconnected banner')
  const host2 = await hostCtx.newPage()
  trackConsole(host2, errors)
  await host2.goto(`${BASE}/host`)
  await host2.waitForSelector('[data-testid=host-page]')
  check(await waitFor(async () => (await ann.locator('[data-testid=banner-host-away]').count()) === 0, 10000) && (await activeCode()) === code, 'host back in the same party: banner clears')
  await unlockHostSound(host2)

  // 12. Desktop guest layout
  const desk = await newPage({ viewport: { width: 1440, height: 900 } })
  await joinAs(desk, 'dana')
  await desk.fill('[data-testid=search-input]', 'daft punk')
  await waitFor(async () => (await desk.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const searchBox = await desk.locator('[data-testid=search-input]').boundingBox()
  const queueBox = await desk.locator('[data-testid=guest-queue]').boundingBox()
  check(queueBox && searchBox && queueBox.x > searchBox.x + searchBox.width - 1, 'desktop guest: two-column layout')
  await desk.screenshot({ path: join(OUT, 'guest-desktop.png') })

  // 13. Ban bob -> removed screen (he'll join the next party automatically)
  for (const q of ['kavinsky nightcall', 'm83 midnight city', 'justice dance']) {
    if ((await queueOf(bob)).some((i) => i.mine)) break
    await search(bob, q)
    if ((await firstAction(bob).getAttribute('data-state')) === 'add') await firstAction(bob).click()
    await waitFor(async () => (await queueOf(bob)).some((i) => i.mine), 5000)
    await clearSearch(bob)
  }
  const bobTitle = await waitFor(async () => (await queueOf(bob)).find((i) => i.mine)?.title, 10000)
  const bobRow = host2.locator(`[data-testid=queue-item][data-title="${bobTitle?.replace(/"/g, '\\"')}"]`)
  await bobRow.getByRole('button', { name: 'Ban' }).click()
  await host2.click('[data-testid=confirm-dialog] button:last-child')
  check(await waitFor(async () => (await bob.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'banned', 8000), 'ban: guest sees the removed screen')

  // 13b. Secret co-host name (COHOST_NICKNAME=e2e-cohost-name in the e2e stack): full host powers,
  // shown as "Host"; the secret never reaches anyone else. A near-miss name gets nothing.
  const co = await newPage({ viewport: { width: 1440, height: 900 } })
  await joinAs(co, 'E2E-Cohost-Name')
  const coRole = await waitFor(async () => (await co.locator('[data-testid=controls-panel]').count()) === 1, 5000)
  check(coRole && (await co.getAttribute('[data-testid=controls-panel]', 'data-role')) === 'host' && (await co.locator('[data-testid=ctl-clear]').count()) === 1 && (await co.locator('[data-testid=ctl-end]').count()) === 1 && (await co.locator('[data-testid=ctl-qr]').count()) === 0, 'secret name: the guest gets the full host controls (no QR toggle)')
  await openPeople(desk)
  const coRow = desk.locator('[data-testid=person][data-role=cohost]')
  check(await waitFor(async () => (await coRow.count()) === 1 && (await coRow.textContent()).includes('Host'), 5000), 'others see the co-host as "Host · Co-host"')
  const leakedSecret = (await desk.content()).toLowerCase().includes('e2e-cohost-name') || (await ann.content()).toLowerCase().includes('e2e-cohost-name')
  check(!leakedSecret, 'the secret name is never shown to anyone else')
  await co.selectOption('[data-testid=ctl-song-limit]', '3')
  check(await waitFor(async () => (await ann.getAttribute('[data-testid=pending-count]', 'data-limit')) === '3', 5000), 'the co-host changes host settings (song limit reaches guests)')
  await co.selectOption('[data-testid=ctl-song-limit]', '0')
  const near = await newPage(phone)
  await joinAs(near, 'e2e-cohost')
  await sleep(1000)
  check((await near.locator('[data-testid=controls-panel]').count()) === 0, 'a near-miss name gets no powers')
  await near.context().close()
  await co.context().close()

  // 14. End party -> guests see it, then auto-join the next party (bob too: bans last one party)
  await adminClick(host2, 'ctl-end')
  await host2.click('[data-testid=confirm-dialog] button:last-child')
  const endedA = await waitFor(async () => (await ann.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'room_closed', 8000)
  check(endedA && (await ann.locator('[data-testid=end-note]').count()) === 1, 'end party: guests see "The party has ended" + auto-rejoin note')
  await host2.click('[data-testid=host-restart]')
  await host2.waitForSelector('[data-testid=host-page]')
  const newCode = await activeCode()
  const rejoinA = await waitFor(async () => (await ann.getAttribute('[data-testid=guest-page]', 'data-room').catch(() => null)) === newCode, 10000)
  const rejoinB = await waitFor(async () => (await bob.getAttribute('[data-testid=guest-page]', 'data-room').catch(() => null)) === newCode, 10000)
  check(newCode !== code && rejoinA && rejoinB, 'guests auto-join the next party (including the one banned last time)', `${code} -> ${newCode}`)
  ok('done')
} catch (e) {
  fail('unexpected exception', String(e).split('\n')[0])
} finally {
  const errs = appErrors(errors)
  check(errs.length === 0, 'no app console errors', errs.slice(0, 3).join(' | '))
  carl?.kill()
  await browser.close()
  process.exit(finish() ? 1 : 0)
}
