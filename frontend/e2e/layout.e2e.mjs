// Layout e2e (run via scripts/e2e.sh layout): the PC-first redesign at the window sizes that matter.
//   - Host in a half-width window (~10.5:9, 1050×900): one column (hero above the queue), no
//     horizontal scroll, the player fully visible and room for queue rows.
//   - Host full screen (1920×1080): two columns.
//   - Guest on a PC (1440×900): two columns; on a phone (390×844): stacked, no horizontal scroll.
// Saves screenshots of each to the artifacts folder.
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { OUT, appErrors, cliGuest, findChromium, reporter, sleep, startParty, trackConsole, unlockHostSound, waitFor } from './lib.mjs'

const { check, finish } = reporter('Layout e2e')
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []

const box = (page, testid) => page.locator(`[data-testid=${testid}]`).first().boundingBox()
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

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
  const queue = await box(host, 'sortable-queue')
  const player = await box(host, 'player')
  check(hero && queue && queue.y >= hero.y + hero.height - 1, 'host 1050×900: one column, queue below the hero', JSON.stringify({ hero, queue }))
  check(await noHScroll(host), 'host 1050×900: no horizontal scroll')
  check(player && player.y + player.height <= 900 && player.width >= 560, 'host 1050×900: player fully visible and large', JSON.stringify(player))
  const visibleRows = await host.$$eval('[data-testid=queue-item]', (els) => els.filter((e) => e.getBoundingClientRect().bottom <= window.innerHeight).length)
  check(visibleRows >= 3, 'host 1050×900: at least 3 queue rows visible', `${visibleRows} rows`)
  check((await host.locator('[data-testid=queue-item][data-dim=true]').count()) > 0, 'autoplay rows are dimmed at 0 votes')
  await host.screenshot({ path: join(OUT, 'layout-host-1050.png') })

  await host.click('[data-testid=admin-open]')
  await host.waitForSelector('[data-testid=admin-panel]')
  await sleep(400) // let the open animation finish
  check((await host.locator('[data-testid=admin-panel] [data-testid=ctl-end]').count()) === 1 && (await host.locator('[data-testid=admin-panel] [data-testid=import-url]').count()) === 1, 'host Admin Panel groups every control')
  await host.screenshot({ path: join(OUT, 'layout-host-admin.png') })
  await host.keyboard.press('Escape')
  await host.click('[data-testid=people-open]')
  await host.waitForSelector('[data-testid=people-drawer]')
  await sleep(400)
  await host.screenshot({ path: join(OUT, 'layout-host-people.png') })
  await host.keyboard.press('Escape')
  await host.keyboard.press('h')
  await sleep(300)
  check((await host.locator('[data-testid=host-toolbar]').count()) === 0 && (await host.locator('[data-testid=drag-handle]').count()) === 0, 'clean stream (H): no toolbar, no row buttons')
  await host.screenshot({ path: join(OUT, 'layout-host-clean.png') })
  await host.keyboard.press('h')

  // Host, full screen
  await host.setViewportSize({ width: 1920, height: 1080 })
  await sleep(500)
  const hero2 = await box(host, 'host-hero')
  const queue2 = await box(host, 'sortable-queue')
  check(hero2 && queue2 && queue2.x >= hero2.x + hero2.width - 1, 'host 1920×1080: two columns', JSON.stringify({ hero2, queue2 }))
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
  check(card && gq && gq.x >= card.x + card.width - 1, 'guest 1440×900: two columns', JSON.stringify({ card, gq }))
  check(await noHScroll(guest), 'guest 1440×900: no horizontal scroll')
  await guest.screenshot({ path: join(OUT, 'layout-guest-1440.png') })
  await guest.click('[data-testid=listen-toggle]')
  await sleep(2500)
  await guest.screenshot({ path: join(OUT, 'layout-guest-1440-listening.png') })
  await guest.click('[data-testid=listen-toggle]')

  // Guest on a phone
  await guest.setViewportSize({ width: 390, height: 844 })
  await sleep(500)
  const card3 = await box(guest, 'player-card')
  const gq3 = await box(guest, 'guest-queue')
  check(card3 && gq3 && gq3.y >= card3.y + card3.height - 1, 'guest 390×844: stacked', JSON.stringify({ card3, gq3 }))
  check(await noHScroll(guest), 'guest 390×844: no horizontal scroll')
  await guest.screenshot({ path: join(OUT, 'layout-guest-390.png'), fullPage: true })

  const own = appErrors(errors)
  check(own.length === 0, 'no app console errors', own.slice(0, 3).join(' | '))
} catch (err) {
  check(false, 'layout run crashed', String(err))
} finally {
  ann?.kill()
  await browser.close()
}
process.exit(finish() ? 1 : 0)
