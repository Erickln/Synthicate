// Shared helpers for the e2e tests (run via scripts/e2e.sh).
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const BASE = process.env.BASE ?? 'http://localhost:5173'
export const WS_URL = process.env.WS_URL ?? 'ws://localhost:8080/ws'
export const WSCLIENT = process.env.WSCLIENT
export const OUT = process.env.OUT ?? 'e2e/artifacts'
mkdirSync(OUT, { recursive: true })

export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH
  const cache = join(homedir(), '.cache', 'ms-playwright')
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : []
  for (const d of dirs) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
      const p = join(cache, d, sub)
      if (existsSync(p)) return p
    }
  }
  throw new Error('No Chromium found. Run `npx playwright install chromium` or set CHROMIUM_PATH.')
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitFor(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(step)
  }
  return null
}

/** Collects PASS/FAIL results and prints a summary. */
export function reporter(title) {
  const results = []
  console.log(title)
  const ok = (name, detail = '') => { results.push(['PASS', name]); console.log(`  \x1b[32mPASS\x1b[0m ${name} ${detail}`) }
  const fail = (name, detail = '') => { results.push(['FAIL', name]); console.log(`  \x1b[31mFAIL\x1b[0m ${name} ${detail}`) }
  return {
    ok,
    fail,
    check: (cond, name, detail = '') => (cond ? ok(name, detail) : fail(name, detail)),
    finish() {
      const failed = results.filter((r) => r[0] === 'FAIL').length
      console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}\n`)
      return failed
    },
  }
}

/** A simulated guest using the wsclient CLI. */
export function cliGuest(nick, code) {
  if (!WSCLIENT) throw new Error('WSCLIENT env var (path to the wsclient binary) is required')
  const p = spawn(WSCLIENT, ['-url', WS_URL, '-room', code, '-nick', nick], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const collect = (d) => lines.push(...String(d).split('\n').filter(Boolean))
  p.stdout.on('data', collect)
  p.stderr.on('data', collect)
  return {
    say: (cmd) => p.stdin.write(cmd + '\n'),
    has: (re) => lines.some((l) => re.test(l)),
    tail: (n = 6) => lines.slice(-n).join('\n'),
    lines: () => lines,
    kill: () => p.kill(),
  }
}

/** Console errors from the app itself (YouTube's embed is noisy; ignore third-party messages). */
export function trackConsole(page, sink) {
  // Keep the source URL so messages from YouTube's player iframe can be told apart from ours.
  page.on('console', (m) => { if (m.type() === 'error') sink.push(`${m.text()} @ ${m.location()?.url ?? ''}`) })
  page.on('pageerror', (e) => sink.push(String(e)))
}

export const appErrors = (errors) =>
  errors.filter((e) => !/youtube|doubleclick|googlevideo|ERR_BLOCKED|favicon|Failed to load resource/i.test(e))

/** Creates a room from the landing page; returns its code. */
export async function createRoom(page) {
  await page.goto(BASE)
  await page.click('[data-testid=create-room]')
  await page.waitForURL(/\/host\/[A-Z0-9]{4}$/, { timeout: 10000 })
  return (await page.textContent('[data-testid=room-code]')).trim()
}

/** Drags `source` onto `target` with real mouse moves (dnd-kit listens to pointer events). */
export async function dragTo(page, source, target) {
  const s = await source.boundingBox()
  const t = await target.boundingBox()
  if (!s || !t) throw new Error('dragTo: element not visible')
  const sx = s.x + s.width / 2
  const sy = s.y + s.height / 2
  await page.mouse.move(sx, sy)
  await page.mouse.down()
  await page.mouse.move(sx, sy + 12, { steps: 4 }) // pass the 5px activation distance
  await page.mouse.move(t.x + t.width / 2, t.y + t.height * 0.35, { steps: 25 })
  await sleep(200)
  await page.mouse.up()
}
