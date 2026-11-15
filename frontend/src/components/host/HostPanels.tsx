import { QRCodeSVG } from 'qrcode.react'
import { t } from '../../i18n/en'

/** Join QR + link (hidden by default; Q or Show QR in the controls shows it). */
export function JoinPanel({ url, compact = false }: { url: string; compact?: boolean }) {
  return (
    <section className={`glass flex shrink-0 items-center gap-4 rounded-3xl text-left ${compact ? 'p-3' : 'p-4'}`} data-testid="join-panel">
      <div className="shrink-0 rounded-2xl bg-white p-2.5">
        <QRCodeSVG value={url} size={compact ? 110 : 150} level="M" data-testid="room-qr" />
      </div>
      <div className="min-w-0">
        <h2 className="text-xs font-bold uppercase tracking-[0.3em] text-accent-2">{t.host.joinTitle}</h2>
        <p className="mt-1 text-sm text-muted">{t.host.scanHint}</p>
        <p className="mt-0.5 break-all text-base font-semibold text-ink" data-testid="join-url">
          {url.replace(/^https?:\/\//, '')}
        </p>
      </div>
    </section>
  )
}
