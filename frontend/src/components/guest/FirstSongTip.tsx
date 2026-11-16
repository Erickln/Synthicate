import { useEffect, useState, type ReactNode } from 'react'
import { t } from '../../i18n/en'
import { readKey, writeKey } from '../../lib/storage'
import { CloseIcon } from '../icons'

const KEY = 'syn.tutorial.addSong'

/**
 * First visit only (remembered per browser, alongside the guest's UUID): the search box jiggles
 * and a small bubble says "Add your first song". Gone for good after the first add or the ✕.
 */
export function FirstSongTip({ active, added, children }: { active: boolean; added: boolean; children: ReactNode }) {
  const [dismissed, setDismissed] = useState(false)
  // The first add ends the tutorial for good (persisted; read back on every render).
  useEffect(() => {
    if (added) writeKey(KEY, 'done')
  }, [added])
  const done = dismissed || readKey(KEY) === 'done'
  const finish = () => {
    writeKey(KEY, 'done')
    setDismissed(true)
  }
  const show = active && !done && !added
  return (
    <div className="relative" data-testid="first-song-tip" data-active={show}>
      <div className={show ? 'animate-jiggle' : ''}>{children}</div>
      {show && (
        <div role="status" className="glass-strong absolute left-4 top-full z-20 mt-3 w-[min(22rem,calc(100%-2rem))] animate-pop-in rounded-2xl p-4 pr-11 shadow-2xl" data-testid="first-song-bubble">
          <span className="absolute -top-2 left-8 h-4 w-4 rotate-45 border-l border-t border-white/10 bg-[rgb(18_16_28)]" aria-hidden />
          <p className="font-bold">{t.tutorial.title}</p>
          <p className="mt-1 text-sm text-muted">{t.tutorial.body}</p>
          <button onClick={finish} aria-label={t.tutorial.dismiss} title={t.tutorial.dismiss} className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-xl text-muted hover:bg-white/10 hover:text-ink" data-testid="first-song-dismiss">
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  )
}
