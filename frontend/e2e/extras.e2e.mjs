// Phase 12 e2e (run via scripts/e2e.sh extras): first-song tutorial, song/artist links, tag tooltips,
// top row (party link, GitHub), and the secret animations (10 logo clicks; vote / add / remove).
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { BASE, OUT, appErrors, cliGuest, endActiveParty, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { check, fail, finish } = reporter('Extras e2e')
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []
const newPage = async (viewport) => {
  const page = await (await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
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
const count = async (page) => Number(await page.getAttribute('[data-testid=effects-layer]', 'data-effects-count'))
async function clickLogo(page, times = 10) {
  for (let i = 0; i < times; i++) await page.click('[data-testid=logo]', { delay: 10 })
}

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

  // 1. First visit: the search jiggles and a bubble says "Add your first song"; ✕ ends it for good.
  const carla = await newPage({ width: 1440, height: 900 })
  await joinAs(carla, 'Carla')
  const bubble = carla.locator('[data-testid=first-song-bubble]')
  check(await waitFor(async () => (await bubble.count()) === 1, 5000) && (await carla.locator('[data-testid=first-song-tip] .animate-jiggle').count()) === 1, 'first visit: search jiggles + "Add your first song" bubble')
  await carla.screenshot({ path: join(OUT, 'extras-tutorial.png') })
  await carla.click('[data-testid=first-song-dismiss]')
  await carla.reload()
  await carla.waitForSelector('[data-testid=guest-page]')
  await sleep(1000)
  check((await bubble.count()) === 0, 'the ✕ opts out for good (still gone after a reload)')

  // 2. Another newcomer: adding a song ends the tutorial by itself.
  const dan = await newPage({ width: 1440, height: 900 })
  await joinAs(dan, 'Dan')
  await waitFor(async () => (await dan.locator('[data-testid=first-song-bubble]').count()) === 1, 5000)
  await dan.fill('[data-testid=search-input]', 'mgmt electric feel')
  await waitFor(async () => (await dan.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const action = dan.locator('[data-testid=search-result] [data-testid=result-action][data-state=add]').first()
  if ((await action.count()) > 0) await action.click()
  await dan.click('[data-testid=search-clear]')
  check(await waitFor(async () => Number(await dan.getAttribute('[data-testid=pending-count]', 'data-count')) >= 1 && (await dan.locator('[data-testid=first-song-bubble]').count()) === 0, 8000), 'adding the first song ends the tutorial')

  // 3. Song and artist links (YouTube Music; YouTube for official videos), opening in a new tab.
  const row = carla.locator('[data-testid=guest-queue-item]').first()
  const songHref = await row.locator('[data-testid=song-link]').getAttribute('href')
  const artistHref = await row.locator('[data-testid=artist-link]').getAttribute('href')
  const target = await row.locator('[data-testid=song-link]').getAttribute('target')
  check(/^https:\/\/(music|www)\.youtube\.com\/watch\?v=[\w-]{11}$/.test(songHref ?? '') && /^https:\/\/music\.youtube\.com\/(channel\/[\w-]+|search\?q=)/.test(artistHref ?? '') && target === '_blank', 'queue titles and artists link to YouTube Music', `${songHref} · ${artistHref}`)
  const heroHref = await carla.locator('[data-testid=guest-now-title] a').getAttribute('href')
  check(/youtube\.com\/watch\?v=/.test(heroHref ?? ''), 'the current song links too', heroHref ?? '')
  check((await row.locator('[data-testid=artist-link]').getAttribute('href'))?.includes('/channel/') ?? false, 'artist links go to the artist page (YouTube Music channel)')

  // 4. Tags explain themselves on hover.
  await carla.locator('[data-testid=guest-queue-item] [data-testid=badge-autoplay]').first().hover()
  const tip = await waitFor(async () => (await carla.locator('[data-testid=tooltip]').count()) > 0 && (await carla.locator('[data-testid=tooltip]').textContent()), 3000)
  check(tip && /autoplay/i.test(tip) && tip.length > 60, 'hovering the Autoplay tag shows details', tip ?? '')
  await carla.locator('[data-testid=guest-queue-item] [data-testid=kind-badge]').first().hover()
  const tip2 = await waitFor(async () => carla.locator('[data-testid=tooltip]').textContent().catch(() => null), 3000)
  check(tip2 && /official/i.test(tip2), 'hovering the Song/Video tag shows details', tip2 ?? '')

  // 5. Top row: party link chip and the GitHub "open source" button.
  const repo = await carla.getAttribute('[data-testid=github-link]', 'href')
  const hostRepo = await host.getAttribute('[data-testid=github-link]', 'href')
  check(repo === 'https://github.com/Erickln/Synthicate' && hostRepo === repo, 'GitHub "Open source" button in the top row', repo ?? '')
  check((await host.locator('[data-testid=party-link] [data-testid=ctl-qr]').count()) === 1 && (await host.locator('[data-testid=controls-panel] [data-testid=ctl-copy-url]').count()) === 0, 'host: party link chip (Copy + QR) moved to the top row')
  await host.click('[data-testid=ctl-qr]')
  check(await waitFor(async () => (await host.locator('[data-testid=join-panel]').count()) === 1, 3000), 'the top-row QR button shows the QR card')
  await host.click('[data-testid=ctl-qr]')

  // 6. Secret animations: off by default; 10 quick logo clicks turn them on (this device only).
  check((await carla.getAttribute('[data-testid=effects-layer]', 'data-effects')) === 'off' && (await carla.locator('[data-testid=effects-menu]').count()) === 0, 'animations are off by default (and hidden)')
  await clickLogo(carla, 5)
  await sleep(4500)
  await clickLogo(carla, 5)
  check((await carla.getAttribute('[data-testid=effects-layer]', 'data-effects')) === 'off', 'slow clicks do nothing')
  await clickLogo(carla)
  check(await waitFor(async () => (await carla.getAttribute('[data-testid=effects-layer]', 'data-effects')) === 'on', 2000) && (await carla.locator('[data-testid=effects-menu]').count()) === 1, '10 quick logo clicks unlock the animations')
  check((await host.getAttribute('[data-testid=effects-layer]', 'data-effects')) === 'off', 'only on that device')

  // Someone votes → fireworks on Carla's screen.
  let before = await count(carla)
  const voteRow = host.locator('[data-testid=queue-item][data-votes="0"]').nth(1)
  await voteRow.locator('[data-testid=vote-button]').click()
  check(await waitFor(async () => (await count(carla)) > before, 5000), 'a vote anywhere sets off fireworks', `count ${before} -> ${await count(carla)}`)
  await sleep(1200)
  await carla.screenshot({ path: join(OUT, 'extras-fireworks.png') })
  // Someone adds a song → sparkles.
  before = await count(carla)
  ann.say('find phoenix lisztomania')
  check(await waitFor(async () => (await count(carla)) > before, 15000), 'a new song gets sparkles', `count ${before} -> ${await count(carla)}`)
  // The host removes a song → it burns.
  before = await count(carla)
  const victim = host.locator('[data-testid=queue-item]').nth(2)
  await victim.hover()
  await victim.locator('[data-testid=row-remove]').click()
  check(await waitFor(async () => (await count(carla)) > before, 5000), 'a removed song burns', `count ${before} -> ${await count(carla)}`)
  await sleep(500)
  await carla.screenshot({ path: join(OUT, 'extras-burn.png') })
  // Settings: style and intensity; 10 more clicks turn it off again.
  await carla.click('[data-testid=effects-menu]')
  await carla.selectOption('[data-testid=effects-set]', 'subtle')
  await carla.click('[data-testid="effects-intensity-1.5"]')
  const saved = await carla.evaluate(() => localStorage.getItem('syn.effects'))
  check(saved?.includes('"subtle"') && saved.includes('1.5'), 'animation style and intensity are saved per device', saved ?? '')
  await carla.keyboard.press('Escape')
  await carla.locator('body').click({ position: { x: 5, y: 600 } }) // drop focus from the settings
  await clickLogo(carla)
  const state = await carla.getAttribute('[data-testid=effects-layer]', 'data-effects')
  if (state !== 'off') console.log('    debug: effects still', state, await carla.evaluate(() => localStorage.getItem('syn.effects')))
  check(await waitFor(async () => (await carla.getAttribute('[data-testid=effects-layer]', 'data-effects')) === 'off', 2000), '10 more clicks turn them off')

  const own = appErrors(errors)
  check(own.length === 0, 'no app console errors', own.slice(0, 3).join(' | '))
} catch (err) {
  fail('extras run crashed', String(err).split('\n')[0])
} finally {
  ann?.kill()
  await endActiveParty() // the next suite expects no party running
  await browser.close()
}
process.exit(finish() ? 1 : 0)
