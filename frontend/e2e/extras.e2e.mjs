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

  // 5b. Lyrics (YouTube Music, else LRCLIB; live network): toggle, timed lines follow the music,
  // "current line" mode, resizable, all remembered after a reload.
  await carla.click('[data-testid=lyrics-toggle]')
  const lyr = carla.locator('[data-testid=lyrics-panel]')
  const lyrStatus = await waitFor(async () => { const st = await lyr.getAttribute('data-status').catch(() => null); return st === 'ready' || st === 'none' || st === 'error' ? st : null }, 30000)
  const lyrSource = await lyr.getAttribute('data-source').catch(() => null)
  const lyrSynced = (await lyr.getAttribute('data-synced').catch(() => null)) === 'true'
  check(lyrStatus === 'ready' && lyrSynced, 'the lyrics panel opens with timed lyrics for the current song', `status=${lyrStatus} source=${lyrSource} synced=${lyrSynced}`)
  check(await waitFor(async () => (await carla.locator('[data-testid=lyrics-line][data-current=true]').count()) === 1, 30000), 'the current line is highlighted as the song plays', `${await carla.locator('[data-testid=lyrics-line]').count()} lines`)
  await carla.click('[data-testid=lyrics-mode-line]')
  const curLine = await waitFor(async () => (await carla.locator('[data-testid=lyrics-current]').textContent().catch(() => ''))?.trim() || null, 5000)
  check(curLine && (await lyr.getAttribute('data-mode')) === 'line', '"Current line" mode shows the line being sung', curLine ?? '')
  await carla.screenshot({ path: join(OUT, 'extras-lyrics.png') })
  const h0 = (await lyr.boundingBox())?.height ?? 0
  const handle = await carla.locator('[data-testid=lyrics-resize]').boundingBox()
  await carla.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await carla.mouse.down()
  await carla.mouse.move(handle.x + handle.width / 2, handle.y + 120, { steps: 10 })
  await carla.mouse.up()
  await sleep(300)
  const h1 = (await lyr.boundingBox())?.height ?? 0
  await carla.reload()
  await carla.waitForSelector('[data-testid=lyrics-panel]', { timeout: 15000 })
  await sleep(800)
  const h2 = (await carla.locator('[data-testid=lyrics-panel]').boundingBox())?.height ?? 0
  const modeKept = await carla.getAttribute('[data-testid=lyrics-panel]', 'data-mode')
  check(h1 > h0 + 60 && Math.abs(h2 - h1) < 12 && modeKept === 'line', 'dragging resizes the lyrics; open, mode and size survive a reload', `${Math.round(h0)} -> ${Math.round(h1)} -> ${Math.round(h2)} px, mode=${modeKept}`)
  await carla.click('[data-testid=lyrics-toggle]')
  check((await carla.locator('[data-testid=lyrics-panel]').count()) === 0, 'the Lyrics button hides the panel')

  // 5b2. Regression: lyrics opened on several screens at once used to leave the search client stuck
  // in YouTube Music's mobile mode, and every search then said "No songs found".
  const lyricsPages = [host, carla, dan]
  await Promise.all(lyricsPages.map((p) => p.click('[data-testid=lyrics-toggle]')))
  await waitFor(async () => {
    const states = await Promise.all(lyricsPages.map((p) => p.getAttribute('[data-testid=lyrics-panel]', 'data-status').catch(() => 'loading')))
    return states.every((s) => s !== 'loading')
  }, 30000)
  const found = []
  for (const q of ['daft punk', 'queen bohemian rhapsody', 'bad bunny']) {
    await dan.fill('[data-testid=search-input]', q)
    await waitFor(async () => (await dan.getAttribute('[data-testid=search-results]', 'data-status').catch(() => null)) === 'done', 20000)
    found.push(await dan.locator('[data-testid=search-result]').count())
  }
  await dan.click('[data-testid=search-clear]')
  check(found.every((n) => n > 0), 'search still finds songs after lyrics open on three screens at once', found.join(', '))
  await Promise.all(lyricsPages.map((p) => p.click('[data-testid=lyrics-toggle]')))

  // 5c. Host: title on the left, artist + tags on the right; hover details on the resize wall.
  const titleBox = await host.locator('[data-testid=now-title]').boundingBox()
  const metaBox = await host.locator('[data-testid=hero-meta]').boundingBox()
  check(titleBox && metaBox && metaBox.x > titleBox.x + 100 && metaBox.y < titleBox.y + titleBox.height, 'host hero: artist and tags sit to the right of the title', JSON.stringify({ titleBox, metaBox }))
  await host.locator('[data-testid=split-handle]').hover()
  const splitTip = await waitFor(async () => host.locator('[data-testid=tooltip]').textContent().catch(() => null), 3000)
  check(splitTip && /resize/i.test(splitTip), 'hovering the resize wall explains it', splitTip ?? '')

  // 5d. Play now (host): any queued song starts right away.
  const heroH = async () => [(await host.locator('[data-testid=now-playing]').boundingBox())?.height ?? 0, (await carla.locator('[data-testid=guest-now-playing]').boundingBox())?.height ?? 0]
  const heightsBefore = await heroH()
  const pick = host.locator('[data-testid=queue-item]').nth(3)
  const pickTitle = await pick.getAttribute('data-title')
  await pick.hover()
  await pick.locator('[data-testid=row-play-now]').hover()
  const playTip = await waitFor(async () => host.locator('[data-testid=tooltip]').textContent().catch(() => null), 3000)
  await pick.locator('[data-testid=row-play-now]').click()
  check(await waitFor(async () => (await host.locator('[data-testid=now-title]').textContent()) === pickTitle && (await carla.locator('[data-testid=guest-now-title]').textContent()) === pickTitle, 10000), 'Play now starts that song for everyone', `${pickTitle} · tip: ${playTip}`)
  await unlockHostSound(host)
  await sleep(500)
  const heightsAfter = await heroH()
  check(Math.abs(heightsAfter[0] - heightsBefore[0]) < 1 && Math.abs(heightsAfter[1] - heightsBefore[1]) < 1, 'Now Playing keeps the same height from song to song (host and guest)', `host ${heightsBefore[0]} -> ${heightsAfter[0]}, guest ${heightsBefore[1]} -> ${heightsAfter[1]}`)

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
