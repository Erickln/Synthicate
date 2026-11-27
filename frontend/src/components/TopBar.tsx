import { useRef, useState } from 'react'
import { useEffectsPrefs, INTENSITIES } from '../effects/prefs'
import { EFFECT_SETS } from '../effects/registry'
import { MAX_LEVEL } from '../effects/chaos/chaos'
import { useChaosPrefs } from '../effects/chaos/prefs'
import { registerClick } from '../effects/unlock'
import { useEscape } from '../hooks/useEscape'
import { t } from '../i18n/en'
import { copyPartyLink } from '../lib/clipboard'
import { useRoomStore } from '../stores/roomStore'
import { Brand } from './common'
import { CopyIcon, GitHubIcon, LinkIcon, QrIcon, SparkleIcon } from './icons'
import { Tip } from './ui/Tip'

/** The logo. Secret: 10 quick clicks toggle the animations on this device. */
export function LogoButton({ className = 'text-2xl' }: { className?: string }) {
  const clicks = useRef<number[]>([])
  const onClick = () => {
    const res = registerClick(clicks.current, Date.now())
    clicks.current = res.times
    if (!res.triggered) return
    const { enabled, update } = useEffectsPrefs.getState()
    update({ enabled: !enabled })
    useRoomStore.getState().pushToast(enabled ? t.effects.off : t.effects.on, 'info')
  }
  return (
    <button onClick={onClick} className="mr-1 shrink-0 select-none rounded-xl focus-visible:outline-none" aria-label={t.appName} data-testid="logo">
      <Brand className={className} />
    </button>
  )
}

/** The public party link, with Copy (and, for the host, the QR card toggle). */
export function PartyLinkChip({ url, qr }: { url: string; qr?: { shown: boolean; onToggle: () => void } }) {
  const short = url.replace(/^https?:\/\//, '').replace(/\/$/, '')
  return (
    <div className="glass flex min-h-11 min-w-0 items-center gap-1 rounded-2xl py-1 pl-3 pr-1" data-testid="party-link">
      <LinkIcon className="h-4 w-4 shrink-0 text-accent-2" />
      <span className="min-w-0 truncate text-sm font-semibold text-ink" title={url} data-testid="party-link-url">
        {short}
      </span>
      <button onClick={() => copyPartyLink(url)} className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-muted hover:bg-white/10 hover:text-ink" title={t.host.copyUrl} data-testid="ctl-copy-url">
        <CopyIcon className="h-4 w-4" />
        <span className="hidden lg:inline">{t.admin.copyShort}</span>
      </button>
      {qr && (
        <button
          onClick={qr.onToggle}
          aria-pressed={qr.shown}
          className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold hover:bg-white/10 hover:text-ink ${qr.shown ? 'bg-white/15 text-ink' : 'text-muted'}`}
          title={qr.shown ? t.host.hideQr : t.host.showQr}
          data-testid="ctl-qr"
        >
          <QrIcon className="h-4 w-4" />
          <span className="hidden lg:inline">QR</span>
        </button>
      )}
    </div>
  )
}

/** "Open source" button: opens the GitHub repository in a new tab. */
export function GitHubButton() {
  return (
    <Tip text={t.tips.github}>
      <a
        href={t.repoUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="glass inline-flex min-h-11 shrink-0 items-center gap-2 rounded-2xl px-3.5 text-sm font-semibold text-ink hover:bg-white/10"
        data-testid="github-link"
      >
        <GitHubIcon className="h-5 w-5" />
        <span className="hidden sm:inline">{t.effects.openSource}</span>
      </a>
    </Tip>
  )
}

/** Shown only once the secret animations are unlocked: pick the set and intensity, or turn off. */
export function EffectsMenu() {
  const { enabled, set, intensity, update } = useEffectsPrefs()
  const [open, setOpen] = useState(false)
  useEscape(() => setOpen(false))
  if (!enabled) return null
  return (
    <div className="relative shrink-0">
      <button onClick={() => setOpen((o) => !o)} className="glass flex h-11 w-11 items-center justify-center rounded-2xl text-warn hover:bg-white/10" aria-label={t.effects.title} aria-expanded={open} data-testid="effects-menu">
        <SparkleIcon className="h-5 w-5" />
      </button>
      {open && (
        <div className="glass-strong absolute right-0 top-full z-50 mt-2 flex w-64 animate-pop-in flex-col gap-3 rounded-2xl p-4 shadow-2xl" data-testid="effects-settings">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-muted">{t.effects.title}</p>
          <label className="flex items-center justify-between gap-2 text-sm font-semibold">
            {t.effects.set}
            <select value={set} onChange={(e) => update({ set: e.target.value })} className="rounded-xl bg-white/10 px-2.5 py-1.5 font-bold outline-none" data-testid="effects-set">
              {EFFECT_SETS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center justify-between gap-2 text-sm font-semibold">
            {t.effects.intensity}
            <div className="flex gap-1">
              {INTENSITIES.map((n) => (
                <button key={n} onClick={() => update({ intensity: n })} className={`rounded-lg px-2.5 py-1 text-sm font-bold ${intensity === n ? 'bg-accent-grad text-white' : 'bg-white/10 text-muted hover:text-ink'}`} data-testid={`effects-intensity-${n}`}>
                  {n}×
                </button>
              ))}
            </div>
          </div>
          <button onClick={() => update({ enabled: false })} className="rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-muted hover:text-ink" data-testid="effects-off">
            {t.effects.turnOff}
          </button>
        </div>
      )}
    </div>
  )
}

/** Chaos Mode settings (secret: shown once unlocked by toggling the lyrics 10 times in a row). */
export function ChaosMenu() {
  const { unlocked, enabled, level, update } = useChaosPrefs()
  const [open, setOpen] = useState(false)
  useEscape(() => setOpen(false))
  if (!unlocked) return null
  const levelName = t.chaos.levels[level] ?? t.chaos.levels[0]
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`glass flex h-11 w-11 items-center justify-center rounded-2xl text-lg hover:bg-white/10 ${enabled ? '' : 'opacity-60'}`}
        aria-label={t.chaos.title}
        aria-expanded={open}
        data-testid="chaos-menu"
      >
        <span aria-hidden>🎉</span>
      </button>
      {open && (
        <div className="glass-strong absolute right-0 top-full z-50 mt-2 flex w-72 animate-pop-in flex-col gap-3 rounded-2xl p-4 shadow-2xl" data-testid="chaos-settings">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-muted">{t.chaos.title}</p>
          <label className="flex cursor-pointer items-center justify-between gap-2 text-sm font-semibold">
            {t.chaos.enabled}
            <input type="checkbox" checked={enabled} onChange={(e) => update({ enabled: e.target.checked })} className="h-5 w-5 accent-accent" data-testid="chaos-enabled" />
          </label>
          <div className="flex flex-col gap-2 text-sm font-semibold">
            <div className="flex items-center justify-between gap-2">
              {t.chaos.intensity}
              <span className="font-bold text-accent-2" data-testid="chaos-level-name">
                {levelName}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={MAX_LEVEL}
              step={1}
              value={level}
              onChange={(e) => update({ level: Number(e.target.value) })}
              aria-label={t.chaos.intensity}
              aria-valuetext={levelName}
              className="range-lg w-full cursor-pointer"
              style={{ '--fill': `${(level / MAX_LEVEL) * 100}%` } as React.CSSProperties}
              data-testid="chaos-level"
            />
            <div className="flex justify-between text-[11px] font-medium text-muted">
              <span>{t.chaos.levels[0]}</span>
              <span>{t.chaos.levels[MAX_LEVEL]}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
