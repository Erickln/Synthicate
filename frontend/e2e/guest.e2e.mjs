// Automated Guest-view acceptance test (run via scripts/e2e.sh).
//
// Browser contexts: the Host (desktop) and two guests on phone viewports (ann, bob), each with its
// own localStorage (= its own anonymous guest ID), plus a CLI guest (carl) and a desktop guest.
// Real YouTube Music search results are used, so titles are read from the page, not hardcoded.
import { chromium, devices } from 'playwright-core'
import { join } from 'node:path'
import { BASE, OUT, appErrors, cliGuest, createRoom, dragTo, findChromium, reporter, sleep, trackConsole, waitFor } from './lib.mjs'

const { ok, fail, check, finish } = reporter('Guest view e2e')
const phone = { ...devices['iPhone 13'], defaultBrowserType: undefined }
delete phone.defaultBrowserType

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--mute-audio'] })
const errors = []
const newPage = async (opts) => {
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  trackConsole(page, errors)
  return page
}

// ---- page helpers ----
const queueOf = (page) =>
  page.$$eval('[data-testid=guest-queue-item]', (els) =>
    els.map((e) => ({ title: e.dataset.title, votes: Number(e.dataset.votes), voted: e.dataset.voted === 'true', mine: e.dataset.mine === 'true' })),
  )
const hostQueue = (page) => page.$$eval('[data-testid=queue-item]', (els) => els.map((e) => ({ title: e.dataset.title, votes: Number(e.dataset.votes) })))
const itemIn = async (page, title) => (await queueOf(page)).find((i) => i.title === title)

async function joinAs(page, code, nick) {
  await page.goto(`${BASE}/join/${code}`)
  await page.waitForSelector('[data-testid=nickname-prompt]')
  await page.fill('[data-testid=nickname-input]', nick)
  await page.click('[data-testid=nickname-save]')
  await page.waitForSelector('[data-testid=guest-page]')
  return waitFor(async () => (await page.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open')
}

/** Searches and returns the first result's title and action state. */
async function search(page, q) {
  await page.fill('[data-testid=search-input]', q)
  await waitFor(async () => (await page.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  const first = page.locator('[data-testid=search-result]').first()
  return { title: await first.getAttribute('data-title'), state: await first.locator('[data-testid=result-action]').getAttribute('data-state'), first }
}
const firstAction = (page) => page.locator('[data-testid=search-result]').first().locator('[data-testid=result-action]')
const clearSearch = (page) => page.click('[data-testid=search-clear]')
const voteButton = (page, title) => page.locator(`[data-testid=guest-queue-item][data-title="${title.replace(/"/g, '\\"')}"] [data-testid=vote-button]`)

let carl
try {
  // 1. Host creates the room (party NOT started, so the queue stays put while guests act)
  const host = await newPage({ viewport: { width: 1920, height: 1080 } })
  const code = await createRoom(host)
  ok('host created room', code)

  // 2. Two phone guests join with nicknames
  const ann = await newPage(phone)
  const bob = await newPage(phone)
  check((await joinAs(ann, code, 'ann')) && (await joinAs(bob, code, 'bob')), 'two phone guests join with nicknames')
  check((await ann.textContent('[data-testid=change-name]')).includes('ann'), 'nickname shown in header')

  // 3. ann searches and adds a real song -> appears for bob and on the host
  const r1 = await search(ann, 'daft punk get lucky')
  check(r1.title && r1.state === 'add', 'search returns real results with Add', r1.title ?? '')
  await firstAction(ann).click()
  const seenByBob = await waitFor(async () => (await itemIn(bob, r1.title))?.votes === 1)
  const seenByHost = await waitFor(async () => (await hostQueue(host)).some((i) => i.title === r1.title))
  check(seenByBob && seenByHost, 'added song appears for other guests and on the host')
  check(await waitFor(async () => (await firstAction(ann).getAttribute('data-state')) === 'voted'), 'adder sees their song as "Voted"')

  // 4. bob searches the same song: "In queue · Vote" -> tap -> 2 votes, shown as Voted
  const r2 = await search(bob, 'daft punk get lucky')
  check(r2.title === r1.title && r2.state === 'queued', 'same song shows "In queue · Vote" for another guest')
  await firstAction(bob).click()
  check(await waitFor(async () => (await firstAction(bob).getAttribute('data-state')) === 'voted'), 'voting from search marks it Voted')
  await clearSearch(ann)
  check(await waitFor(async () => (await itemIn(ann, r1.title))?.votes === 2), 'vote count updates live (2 votes)')
  await clearSearch(bob)

  // 5. Simultaneous votes from both phones on a song added by a third guest (carl, CLI)
  carl = cliGuest('carl', code)
  await sleep(500)
  carl.say('find bruno mars treasure')
  const carlSong = await waitFor(async () => (await queueOf(ann)).find((i) => !i.mine && i.title !== r1.title)?.title)
  check(carlSong, "third guest's song appears", carlSong ?? '')
  await Promise.all([voteButton(ann, carlSong).click(), voteButton(bob, carlSong).click()])
  const converged3 = await waitFor(async () => (await itemIn(ann, carlSong))?.votes === 3 && (await itemIn(bob, carlSong))?.votes === 3 && (await hostQueue(host)).find((i) => i.title === carlSong)?.votes === 3)
  check(converged3, 'simultaneous votes from two phones converge everywhere (3 votes)')
  check((await itemIn(ann, carlSong))?.voted && (await itemIn(bob, carlSong))?.voted, 'each phone shows its own vote as on')
  await Promise.all([voteButton(ann, carlSong).click(), voteButton(bob, carlSong).click()])
  check(await waitFor(async () => (await itemIn(ann, carlSong))?.votes === 1 && (await itemIn(bob, carlSong))?.votes === 1), 'simultaneous un-votes converge (back to 1)')

  // 6. Default: no song limit. ann adds 3 more (4 waiting) without being blocked
  for (const q of ['gorillaz feel good inc', 'pharrell happy', 'michael jackson billie jean']) {
    const r = await search(ann, q)
    check(r.state === 'add', `no default limit: "${q}" can be added`, `state=${r.state}`)
    await firstAction(ann).click()
    await waitFor(async () => (await firstAction(ann).getAttribute('data-state')) === 'voted')
  }
  const four = await waitFor(async () => (await ann.getAttribute('[data-testid=pending-count]', 'data-count')) === '4')
  check(four && (await ann.getAttribute('[data-testid=pending-count]', 'data-limit')) === '0', 'counter shows 4 waiting, unlimited')
  await clearSearch(ann)

  // 7. bob adds a song (used for the ban later), then the host locks the queue
  await search(bob, 'daft punk one more time')
  await firstAction(bob).click()
  const bobSong = await waitFor(async () => (await queueOf(bob)).find((i) => i.mine)?.title, 10000)
  await clearSearch(bob)
  await host.keyboard.press('l')
  check(await waitFor(async () => (await bob.locator('[data-testid=banner-locked]').count()) === 1), 'lock: guests see the locked banner')
  const locked = await search(bob, 'bruno mars uptown funk')
  check(locked.state === 'blocked-locked', 'lock: Add is disabled for guests', `state=${locked.state}`)
  await clearSearch(bob)
  await voteButton(bob, r1.title).click() // bob had voted Get Lucky -> toggles off
  check(await waitFor(async () => (await itemIn(bob, r1.title))?.voted === false), 'lock: voting still works')
  await host.keyboard.press('l')
  check(await waitFor(async () => (await bob.locator('[data-testid=banner-locked]').count()) === 0), 'unlock clears the banner')

  // 8. Host disconnects -> banner after the grace period; host returns -> banner clears
  const hostCtx = host.context()
  await host.close()
  check(await waitFor(async () => (await ann.locator('[data-testid=banner-host-away]').count()) === 1, 8000), 'host away: guests see the disconnected banner')
  const host2 = await hostCtx.newPage()
  trackConsole(host2, errors)
  await host2.goto(`${BASE}/host/${code}`)
  check(await waitFor(async () => (await ann.locator('[data-testid=banner-host-away]').count()) === 0, 10000), 'host back: banner clears')

  // 8b. Host starts the party, then sets "Songs per person" to 2: ann (3+ waiting) is blocked
  await host2.click('[data-testid=start-party]')
  await host2.selectOption('[data-testid=ctl-song-limit]', '2')
  const limited = await waitFor(async () => (await ann.getAttribute('[data-testid=pending-count]', 'data-limit')) === '2')
  const blocked = await search(ann, 'daft punk around the world')
  check(limited && blocked.state === 'blocked-cap' && (await firstAction(ann).textContent()).includes('2/2'), 'host limit 2: guest over the limit is blocked ("2/2 waiting")', `state=${blocked.state}`)
  await ann.screenshot({ path: join(OUT, 'guest-phone-limit.png') })
  await host2.selectOption('[data-testid=ctl-song-limit]', '0')
  check(await waitFor(async () => (await firstAction(ann).getAttribute('data-state')) === 'add'), 'back to unlimited: Add is enabled again')
  await clearSearch(ann)

  // 8c. Host adds a song from the drawer -> guests see "Host pick"
  await host2.click('[data-testid=ctl-add]')
  await host2.fill('[data-testid=add-song-drawer] [data-testid=search-input]', 'the weeknd blinding lights')
  await waitFor(async () => (await host2.getAttribute('[data-testid=add-song-drawer] [data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
  await host2.locator('[data-testid=add-song-drawer] [data-testid=search-result]').first().locator('[data-testid=result-action]').click()
  await host2.click('[data-testid=close-drawer]')
  check(await waitFor(async () => (await ann.locator('[data-testid=guest-queue-item][data-by-host=true] [data-testid=badge-host-pick]').count()) === 1), 'guests see the "Host pick" badge')

  // 8d. Host drags the last song to the top -> guests see it first, "Pinned by host"
  const hostRows = host2.locator('[data-testid=queue-item]')
  const lastTitle = await hostRows.last().getAttribute('data-title')
  await dragTo(host2, hostRows.last().locator('[data-testid=drag-handle]'), hostRows.first())
  const pinnedForGuest = await waitFor(async () => {
    const first = ann.locator('[data-testid=guest-queue-item]').first()
    return (await first.getAttribute('data-title')) === lastTitle && (await first.locator('[data-testid=badge-pinned]').count()) === 1
  })
  check(pinnedForGuest, 'guests see the dragged song first with "Pinned by host"', lastTitle ?? '')
  await ann.screenshot({ path: join(OUT, 'guest-phone-badges.png') })

  // 9. Rename: header updates (reconnects with the new nickname)
  await ann.click('[data-testid=change-name]')
  await ann.fill('[data-testid=nickname-input]', 'annie')
  await ann.click('[data-testid=nickname-save]')
  check(await waitFor(async () => (await ann.textContent('[data-testid=change-name]')).includes('annie') && (await ann.getAttribute('[data-testid=conn-status]', 'data-status')) === 'open'), 'rename updates header and reconnects')

  // 10. Desktop guest: two-column layout (queue stays visible next to search results)
  const desk = await newPage({ viewport: { width: 1440, height: 900 } })
  await joinAs(desk, code, 'dana')
  await search(desk, 'daft punk')
  const searchBox = await desk.locator('[data-testid=search-input]').boundingBox()
  const queueBox = await desk.locator('[data-testid=guest-queue]').boundingBox()
  check(queueBox && searchBox && queueBox.x > searchBox.x + searchBox.width - 1, 'desktop guest: two-column layout (queue beside search)')
  await desk.screenshot({ path: join(OUT, 'guest-desktop.png') })
  await ann.screenshot({ path: join(OUT, 'guest-phone.png') })

  // 11. Ban bob from the host screen -> bob sees the "removed" end screen
  const bobRow = host2.locator(`[data-testid=queue-item][data-title="${bobSong?.replace(/"/g, '\\"')}"]`)
  await bobRow.getByRole('button', { name: 'Ban' }).click()
  await host2.click('[data-testid=confirm-dialog] button:last-child')
  check(await waitFor(async () => (await bob.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'banned', 8000), 'ban: guest sees the removed screen')

  // 12. End party -> remaining guests see "The party has ended"
  await host2.click('[data-testid=ctl-end]')
  await host2.click('[data-testid=confirm-dialog] button:last-child')
  const endedA = await waitFor(async () => (await ann.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'room_closed', 8000)
  const endedD = await waitFor(async () => (await desk.getAttribute('[data-testid=end-screen]', 'data-reason').catch(() => null)) === 'room_closed', 8000)
  check(endedA && endedD, 'end party: guests see "The party has ended"')
} catch (e) {
  fail('unexpected exception', String(e).split('\n')[0])
} finally {
  const errs = appErrors(errors)
  check(errs.length === 0, 'no app console errors', errs.slice(0, 3).join(' | '))
  carl?.kill()
  await browser.close()
  process.exit(finish() ? 1 : 0)
}
