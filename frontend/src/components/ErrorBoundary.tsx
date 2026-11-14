import { Component, type ReactNode } from 'react'
import { t } from '../i18n/en'

/** Last line of defense: never leave a blank page on the stream. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error('UI crashed', error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center" data-testid="crash-screen">
        <h1 className="text-3xl font-bold">{t.end.title.protocol_error}</h1>
        <button onClick={() => window.location.reload()} className="rounded-xl bg-accent px-6 py-3 font-semibold text-white">
          {t.crash.reload}
        </button>
      </main>
    )
  }
}
