import YouTube, { type YouTubeEvent } from 'react-youtube'
import { PLAYER_OPTS } from './player'
import type { DeckViewState } from './useDecks'

/** The decks' YouTube players, stacked; the shown one cross-dissolves in during a fade. */
export function DeckView({ view, onStateChange, onError }: { view: DeckViewState; onStateChange: (e: YouTubeEvent<number>) => void; onError: (e: YouTubeEvent<number>) => void }) {
  return [0, 1].map((i) =>
    view.mounted[i] ? (
      <div
        key={`${i}-${view.epoch}`}
        className={`absolute inset-0 transition-opacity ${view.shown === i ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        style={{ transitionDuration: `${view.fading ? view.fadeMs : 0}ms` }}
        data-testid="player-deck"
        data-deck={i}
        data-active={view.active === i}
        data-ready={view.ready[i]}
      >
        <YouTube className="yt-fill" opts={PLAYER_OPTS} onReady={view.onReady(i)} onStateChange={onStateChange} onError={onError} />
      </div>
    ) : null,
  )
}
