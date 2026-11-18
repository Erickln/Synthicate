// Layout e2e (run via scripts/e2e.sh layout): the two-column split screen at the window sizes that
// matter, with screenshots of each in the artifacts folder.
//   - Host in a half-width window (~10.5:9, 1050×900): left = Now Playing + host controls (all
//     visible, no scrolling), right = queue (fills the height) over the people list. Collapsing the
//     people list grows the queue. No horizontal scroll.
//   - Host full screen (1920×1080): same split.
//   - Guest on a PC (1440×900): two columns, queue + people on the right; on a phone (390×844):
//     stacked, no horizontal scroll.
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { OUT, appErrors, cliGuest, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { check, finish } = reporter('Layout e2e')
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []

const box = (page, testid) => page.locator(`[data-testid=${testid}]`).first().boundingBox()
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
const rightOf = (a, b) => a && b && a.x >= b.x + b.width - 1
const below = (a, b) => a && b && a.y >= b.y + b.height - 1

/** Collapses or expands the people panel and returns the queue's new height. */
async function togglePeople(page, queueId) {
  await page.click('[data-testid=people-toggle]')
  await sleep(300)
  return (await box(page, queueId))?.height ?? 0
}

let ann
try {
  // Host, half-width window
  const hostCtx = await browser.newContext({ viewport: { width: 1050, height: 900 } })
  const host = await hostCtx.newPage()
  trackConsole(host, errors)
  const code = await startParty(host)
  ann = cliGuest('ann', code)
  await sleep(800)
  ann.say('find daft punk get lucky')
  await waitFor(async () => ((await host.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => '')) ?? '').length > 0, 20000)
  await unlockHostSound(host)
  await waitFor(async () => (await host.locator('[data-testid=queue-item]').count()) >= 6, 25000)
  await sleep(1500) // album art fades in

  const hero = await box(host, 'host-hero')
  const controls = await box(host, 'controls-panel')
  const queue = await box(host, 'sortable-queue')
  const people = await box(host, 'people-panel')
  const player = await box(host, 'player')
  check(rightOf(queue, hero) && below(controls, hero), 'host 1050×900: Now Playing + controls on the left, queue on the right', JSON.stringify({ hero, controls, queue }))
  check(below(people, queue) && people && people.y + people.height <= 900, 'host 1050×900: people list under the queue, at the bottom')
  check(controls && controls.y + controls.height <= 900 && (await host.$eval('[data-testid=host-left]', (e) => e.scrollHeight <= e.clientHeight + 1)), 'host 1050×900: every control visible without scrolling', JSON.stringify(controls))
  check(await noHScroll(host), 'host 1050×900: no horizontal scroll')
  check(player && player.width >= 480, 'host 1050×900: player is a good size', JSON.stringify(player))
  check((await host.locator('[data-testid=queue-item][data-dim=true]').count()) > 0, 'autoplay rows are dimmed at 0 votes')
  await host.screenshot({ path: join(OUT, 'layout-host-1050.png') })
  const cf = await box(host, 'crossfade-control')
  const slider = await host.locator('[data-testid=volume-slider]').boundingBox()
  check(cf && slider && slider.width >= 200 && cf.y >= slider.y + slider.height && cf.x + cf.width <= (hero?.x ?? 0) + (hero?.width ?? 0) + 1, 'host 1050×900: the crossfade slider sits under the volume (both wide)', JSON.stringify({ cf, slider }))

  // One song played: the Played strip appears above the queue; opened, everything still fits.
  const firstTitle = await host.locator('[data-testid=now-title]').textContent()
  await waitFor(async () => (await host.evaluate(() => window.__synHost?.lastState())) === 1, 15000)
  const dur = await host.evaluate(() => window.__synHost?.seekNearEnd(2))
  const changed = await waitFor(async () => (await host.locator('[data-testid=now-title]').textContent()) !== firstTitle, 25000)
  if (!changed) console.log('    debug: song did not change', JSON.stringify({ dur, state: await host.evaluate(() => window.__synHost?.lastState()), left: await host.evaluate(() => window.__synHost?.remaining()) }))
  await unlockHostSound(host)
  check(await waitFor(async () => (await host.locator('[data-testid=played-list]').count()) === 1, 8000), 'host: the Played strip appears once a song played')
  await host.click('[data-testid=played-toggle]')
  await sleep(400)
  const pl = await box(host, 'played-list')
  const q2 = await box(host, 'sortable-queue')
  const p2 = await box(host, 'people-panel')
  check(pl && q2 && below(q2, pl) && q2.height >= 150 && p2 && p2.y + p2.height <= 900 && (await noHScroll(host)), 'host 1050×900: Played open above the queue, queue still usable, nothing off-screen', JSON.stringify({ pl, q2, p2 }))
  await host.screenshot({ path: join(OUT, 'layout-host-1050-played.png') })
  await host.click('[data-testid=played-toggle]') // collapsed again for the people-list checks

  const qOpen = (await box(host, "sortable-queue"))?.height ?? 0 // now with the (collapsed) Played strip
  const qCollapsed = await togglePeople(host, 'sortable-queue')
  check(qCollapsed > qOpen + 20 && (await host.locator('[data-testid=people-list]').count()) === 0, 'hiding the people list grows the queue', `${Math.round(qOpen)} -> ${Math.round(qCollapsed)} px`)
  await host.screenshot({ path: join(OUT, 'layout-host-1050-people-hidden.png') })
  const qReopened = await togglePeople(host, 'sortable-queue')
  check(Math.abs(qReopened - qOpen) < 2, 'showing it again shrinks the queue back', `${Math.round(qReopened)} px`)

  await host.keyboard.press('h')
  await sleep(300)
  check((await host.locator('[data-testid=host-toolbar]').count()) === 0 && (await host.locator('[data-testid=controls-panel]').count()) === 0 && (await host.locator('[data-testid=drag-handle]').count()) === 0, 'clean stream (H): no toolbar, controls or row buttons')
  await host.screenshot({ path: join(OUT, 'layout-host-clean.png') })
  await host.keyboard.press('h')

  // Host, half of a 3440×1440 ultra-wide
  await host.setViewportSize({ width: 1720, height: 1440 })
  await sleep(600)
  const uwHero = await box(host, 'host-hero')
  const uwQueue = await box(host, 'sortable-queue')
  const uwControls = await box(host, 'controls-panel')
  check(rightOf(uwQueue, uwHero) && uwControls && uwControls.y + uwControls.height <= 1440 && (await noHScroll(host)), 'host 1720×1440 (half ultra-wide): split, controls visible, no horizontal scroll', JSON.stringify({ uwHero, uwControls }))
  await host.click('[data-testid=played-toggle]')
  await sleep(400)
  const uwPlayed = await box(host, 'played-list')
  check(uwPlayed && below(await box(host, 'sortable-queue'), uwPlayed) && (await noHScroll(host)), 'host 1720×1440: the Played strip fits above the queue', JSON.stringify(uwPlayed))
  await host.screenshot({ path: join(OUT, 'layout-host-1720x1440.png') })
  await host.click('[data-testid=played-toggle]') // back to collapsed for the remaining checks

  // Drag the wall between the columns: the left column grows, and the split survives a reload.
  const handle = await box(host, 'split-handle')
  const heroBefore = uwHero?.width ?? 0
  await host.mouse.move(handle.x + handle.width / 2, handle.y + 200)
  await host.mouse.down()
  await host.mouse.move(handle.x + handle.width / 2 + 160, handle.y + 200, { steps: 12 })
  await host.mouse.up()
  await sleep(300)
  const heroAfter = (await box(host, 'host-hero'))?.width ?? 0
  const splitSaved = await host.getAttribute('[data-testid=host-layout]', 'data-split')
  await host.reload()
  await host.waitForSelector('[data-testid=host-hero]')
  await sleep(500)
  const splitReloaded = await host.getAttribute('[data-testid=host-layout]', 'data-split')
  check(heroAfter > heroBefore + 100 && splitSaved === splitReloaded, 'dragging the divider resizes the columns and is remembered', `${Math.round(heroBefore)} -> ${Math.round(heroAfter)} px, split ${splitSaved} / ${splitReloaded}`)
  await host.dblclick('[data-testid=split-handle]') // back to the default
  await unlockHostSound(host)

  // Host, full screen
  await host.setViewportSize({ width: 1920, height: 1080 })
  await sleep(500)
  check(rightOf(await box(host, 'sortable-queue'), await box(host, 'host-hero')), 'host 1920×1080: same split')
  await host.screenshot({ path: join(OUT, 'layout-host-1920.png') })

  // Guest on a PC
  const guestCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const guest = await guestCtx.newPage()
  trackConsole(guest, errors)
  await guest.goto(`${process.env.BASE}/`)
  await guest.fill('[data-testid=nickname-input]', 'Carla')
  await guest.click('[data-testid=nickname-save]')
  await guest.waitForSelector('[data-testid=guest-queue-item]', { timeout: 15000 })
  await sleep(1500)
  const card = await box(guest, 'player-card')
  const gq = await box(guest, 'guest-queue')
  const gp = await box(guest, 'people-panel')
  check(rightOf(gq, card) && below(gp, gq), 'guest 1440×900: two columns, people list under the queue', JSON.stringify({ card, gq, gp }))
  check(gp && gp.y + gp.height <= 900 + 1, 'guest 1440×900: the right column fills the screen height', JSON.stringify(gp))
  check(await noHScroll(guest), 'guest 1440×900: no horizontal scroll')
  await guest.screenshot({ path: join(OUT, 'layout-guest-1440.png') })
  const gOpen = gq?.height ?? 0
  const gCollapsed = await togglePeople(guest, 'guest-queue')
  check(gCollapsed > gOpen + 20, 'guest: hiding the people list grows the queue', `${Math.round(gOpen)} -> ${Math.round(gCollapsed)} px`)
  await togglePeople(guest, 'guest-queue')

  // Guest on a phone
  await guest.setViewportSize({ width: 390, height: 844 })
  await sleep(500)
  check(below(await box(guest, 'guest-queue'), await box(guest, 'player-card')), 'guest 390×844: stacked')
  check(await noHScroll(guest), 'guest 390×844: no horizontal scroll')
  await guest.screenshot({ path: join(OUT, 'layout-guest-390.png'), fullPage: true })

  // A network blip while the page opens: the YouTube player API script fails once. The player
  // must still come up (the watchdog loads the API again), not stay silent until a reload.
  const blipCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  let blocked = 0
  await blipCtx.route(/www\.youtube\.com\/iframe_api/, (r) => (blocked++ === 0 ? r.abort('internetdisconnected') : r.continue()))
  const blip = await blipCtx.newPage()
  await blip.goto(`${process.env.BASE}/`)
  await blip.fill('[data-testid=nickname-input]', 'Blip')
  await blip.click('[data-testid=nickname-save]')
  const recovered = await waitFor(async () => (await blip.locator('[data-testid=listen-player] [data-testid=player-deck][data-ready=true]').count()) > 0, 40000)
  check(blocked >= 2 && recovered, 'the player recovers when the YouTube API fails to load once', `${blocked} API requests, ready=${recovered}`)
  await blipCtx.close()

  const own = appErrors(errors)
  check(own.length === 0, 'no app console errors', own.slice(0, 3).join(' | '))
} catch (err) {
  check(false, 'layout run crashed', String(err))
} finally {
  ann?.kill()
  await browser.close()
}
process.exit(finish() ? 1 : 0)
