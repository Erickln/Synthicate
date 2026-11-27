// Phase 19 e2e (run via scripts/e2e.sh remote): host-only join alerts, Host Audio Mode (guests
// become a jukebox remote with no player), the autoplay style setting, Chaos Mode (unlock, effects,
// settings, and nothing left running after it's turned off), and the YouTube API watchdog keeping a
// single retry <script>.
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { BASE, OUT, appErrors, cliGuest, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { check, fail, finish } = reporter('Remote / chaos e2e')
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []
const newPage = async (viewport) => {
  const page = await (await browser.newContext({ viewport })).newPage()
  trackConsole(page, errors)
  return page
}
async function joinAs(page, nick) {
  await page.goto(`${BASE}/`)
  await page.fill('[data-testid=nickname-input]', nick)
  await page.click('[data-testid=nickname-save]')
  await page.waitForSelector('[data-testid=guest-page]', { timeout: 15000 })
  await waitFor(async () => (await page.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open')
}
const toastTexts = (page) => page.locator('[aria-live=polite] button').allTextContents()
/** Event listeners registered on document (DevTools protocol), by type. */
async function docListeners(page) {
  const cdp = await page.context().newCDPSession(page)
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'document' })
  const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
  await cdp.detach()
  return listeners.filter((l) => ['click', 'pointerover', 'pointerout', 'input'].includes(l.type)).length
}
const scriptAnimations = (page) => page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length)

let ann
try {
  const host = await newPage({ width: 1050, height: 900 })
  const code = await startParty(host)
  ann = cliGuest('ann', code)
  await sleep(800)
  ann.say('find daft punk get lucky')
  await waitFor(async () => ((await host.locator('[data-testid=now-title]').textContent({ timeout: 500 }).catch(() => '')) ?? '').length > 0, 20000)
  await unlockHostSound(host)
  await waitFor(async () => (await host.locator('[data-testid=queue-item]').count()) >= 5, 25000)

  // 1. Join alerts: the host gets "X joined the party"; guests never see them.
  const carla = await newPage({ width: 1440, height: 900 })
  await joinAs(carla, 'Carla')
  check(await waitFor(async () => (await toastTexts(host)).some((x) => x.includes('Carla joined the party')), 8000), 'the host is told when someone joins', JSON.stringify(await toastTexts(host)))
  const dan = await newPage({ width: 1440, height: 900 })
  await joinAs(dan, 'Dan')
  await waitFor(async () => (await toastTexts(host)).some((x) => x.includes('Dan joined')), 8000)
  await sleep(500)
  check(!(await toastTexts(carla)).some((x) => x.includes('joined')) && !(await toastTexts(dan)).some((x) => x.includes('joined')), 'guests never get join alerts')
  await carla.reload()
  await carla.waitForSelector('[data-testid=guest-page]')
  await sleep(1500)
  check((await toastTexts(host)).filter((x) => x.includes('Carla joined')).length <= 1, "a guest's refresh isn't announced again")

  // 2. Host Audio Mode: guests become a jukebox remote (no player at all), and come back in sync.
  check(await waitFor(async () => (await carla.locator('[data-testid=player-card] iframe').count()) >= 1, 15000), 'normal mode: guests have their own player')
  await host.click('[data-testid=ctl-host-audio]')
  const remote = await waitFor(async () => (await carla.locator('[data-testid=jukebox-card]').count()) === 1 && (await carla.locator('[data-testid=player-card] iframe').count()) === 0, 8000)
  check(remote && (await carla.locator('[data-testid=host-audio-badge]').count()) === 1 && (await carla.locator('[data-testid=volume-control]').count()) === 0, 'Host Audio on: the guest page has no player, a "playing on the host" badge and no volume', `iframes=${await carla.locator('[data-testid=player-card] iframe').count()}`)
  const hostStillPlays = await waitFor(async () => (await host.evaluate(() => window.__synHost?.lastState())) === 1, 8000)
  check(hostStillPlays && (await host.locator('[data-testid=player] iframe').count()) >= 1, 'the host keeps playing')
  const pos1 = Number(await carla.getAttribute('[data-testid=jukebox-progress]', 'data-position'))
  await sleep(2500)
  const pos2 = Number(await carla.getAttribute('[data-testid=jukebox-progress]', 'data-position'))
  check(pos2 > pos1, 'the jukebox card follows the song', `${pos1}s -> ${pos2}s`)
  const before = await carla.locator('[data-testid=guest-queue-item]').count()
  await carla.fill('[data-testid=search-input]', 'mgmt electric feel')
  await waitFor(async () => (await carla.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const addBtn = carla.locator('[data-testid=search-result] [data-testid=result-action][data-state=add]').first()
  if ((await addBtn.count()) > 0) await addBtn.click()
  await carla.click('[data-testid=search-clear]')
  check(await waitFor(async () => (await carla.locator('[data-testid=guest-queue-item][data-mine=true]').count()) >= 1, 8000), 'guests still search and add in Host Audio Mode', `${before} -> ${await carla.locator('[data-testid=guest-queue-item]').count()}`)
  await carla.screenshot({ path: join(OUT, 'remote-jukebox.png') })
  await host.click('[data-testid=ctl-host-audio]')
  const back = await waitFor(async () => (await carla.locator('[data-testid=jukebox-card]').count()) === 0 && (await carla.locator('[data-testid=listen-player] iframe').count()) >= 1, 10000)
  check(back && (await carla.locator('[data-testid=volume-control]').count()) === 1, 'Host Audio off: the player and volume come back')

  // 3. Autoplay style: Party works without an account and replaces the unvoted autoplay songs.
  const autoTitles = () => host.$$eval('[data-testid=queue-item][data-autoplay=true][data-votes="0"]', (els) => els.map((e) => e.dataset.title))
  const oldAuto = new Set(await autoTitles())
  await host.selectOption('[data-testid=ctl-autoplay-style]', 'party')
  const refreshed = await waitFor(async () => {
    const now = await autoTitles()
    return now.length >= 3 && now.filter((x) => oldAuto.has(x)).length <= Math.floor(now.length / 3) ? now : null
  }, 30000)
  check(!!refreshed, 'switching the autoplay style to Party refills autoplay with new songs', JSON.stringify((refreshed ?? (await autoTitles())).slice(0, 4)))
  check((await host.inputValue('[data-testid=ctl-autoplay-style]')) === 'party', 'the style is shown in the controls')
  await host.selectOption('[data-testid=ctl-autoplay-style]', 'familiar')

  // 4. Chaos Mode: 10 lyrics toggles unlock it; effects; settings; nothing left behind when off.
  await dan.bringToFront()
  const baseListeners = await docListeners(dan)
  for (let i = 0; i < 10; i++) await dan.click('[data-testid=lyrics-toggle]', { delay: 10 })
  check(await waitFor(async () => (await dan.getAttribute('[data-testid=chaos-layer]', 'data-chaos')) === 'on', 4000) && (await dan.locator('[data-testid=chaos-menu]').count()) === 1, 'toggling the lyrics 10 times unlocks Chaos Mode')
  check((await carla.getAttribute('[data-testid=chaos-layer]', 'data-chaos')) === 'off', 'only on that device')
  check((await docListeners(dan)) > baseListeners, 'Chaos Mode listens while on', `${baseListeners} -> ${await docListeners(dan)}`)
  const bursts0 = Number(await dan.getAttribute('[data-testid=chaos-layer]', 'data-chaos-bursts'))
  const people = dan.locator('[data-testid=people-toggle]')
  await people.click()
  const wiggling = await scriptAnimations(dan)
  check(Number(await dan.getAttribute('[data-testid=chaos-layer]', 'data-chaos-bursts')) > bursts0 && wiggling > 0, 'clicking a button wiggles it and bursts confetti', `animations=${wiggling}`)
  await people.click()
  await dan.fill('[data-testid=search-input]', 'abc')
  await dan.click('[data-testid=search-clear]')
  await dan.click('[data-testid=chaos-menu]')
  await dan.locator('[data-testid=chaos-level]').fill('4')
  check((await dan.textContent('[data-testid=chaos-level-name]')) === 'Very, Very Annoying' && JSON.parse(await dan.evaluate(() => localStorage.getItem('syn.chaos'))).level === 4, 'intensity goes up to "Very, Very Annoying" and is saved')
  await dan.click('[data-testid=chaos-enabled]')
  await dan.keyboard.press('Escape')
  await sleep(1200)
  const after = await docListeners(dan)
  const leftAnims = await scriptAnimations(dan)
  check((await dan.getAttribute('[data-testid=chaos-layer]', 'data-chaos')) === 'off' && after === baseListeners && leftAnims === 0 && (await dan.locator('[data-testid=chaos-layer] canvas').count()) === 0, 'turning Chaos Mode off leaves no listeners, animations or canvas behind', `listeners ${baseListeners} -> ${after}, animations ${leftAnims}`)
  await dan.reload()
  await dan.waitForSelector('[data-testid=guest-page]')
  check((await dan.locator('[data-testid=chaos-menu]').count()) === 1 && (await dan.getAttribute('[data-testid=chaos-layer]', 'data-chaos')) === 'off', 'once unlocked, the 🎉 menu stays (off) after a reload')

  // 5. The YouTube API watchdog keeps one retry <script>, not one per try.
  const blipCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await blipCtx.route(/www\.youtube\.com\/iframe_api/, (r) => r.abort('internetdisconnected'))
  const blip = await blipCtx.newPage()
  await blip.goto(`${BASE}/`)
  await blip.fill('[data-testid=nickname-input]', 'Blip')
  await blip.click('[data-testid=nickname-save]')
  await sleep(30000) // the watchdog retries every 8 s for the first minute
  const tags = await blip.evaluate(() => document.querySelectorAll('script[src*="iframe_api"]').length)
  check(tags <= 2, 'the YouTube API watchdog keeps a single retry <script> (no pile-up)', `${tags} tags after 30 s`)
  await blipCtx.close()

  const own = appErrors(errors)
  check(own.length === 0, 'no app console errors', own.slice(0, 3).join(' | '))
} catch (err) {
  fail('remote run crashed', String(err))
} finally {
  ann?.close?.()
  await browser.close()
}
process.exit(finish() ? 1 : 0)
