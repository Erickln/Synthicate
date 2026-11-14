// Inline SVG icons: no emoji/icon-font dependency, so they render the same on every stream.
type P = { className?: string }
const base = (className = 'h-5 w-5') => ({ className, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true })

export const SkipIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M5 5.5v13a1 1 0 0 0 1.53.85L16 13.2V18a1 1 0 0 0 2 0V6a1 1 0 0 0-2 0v4.8L6.53 4.65A1 1 0 0 0 5 5.5Z" /></svg>
)
export const PauseIcon = ({ className }: P) => (
  <svg {...base(className)}><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
)
export const PlayIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M7 4.9v14.2a1 1 0 0 0 1.52.85l11.3-7.1a1 1 0 0 0 0-1.7L8.52 4.05A1 1 0 0 0 7 4.9Z" /></svg>
)
export const LockIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 1 1 6 0v3H9Z" /></svg>
)
export const UnlockIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2H9V7a3 3 0 0 1 5.8-1.07 1 1 0 1 0 1.87-.7A5 5 0 0 0 12 2Z" /></svg>
)
export const CloseIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M6.7 5.3a1 1 0 0 0-1.4 1.4L10.6 12l-5.3 5.3a1 1 0 1 0 1.4 1.4l5.3-5.3 5.3 5.3a1 1 0 0 0 1.4-1.4L13.4 12l5.3-5.3a1 1 0 0 0-1.4-1.4L12 10.6 6.7 5.3Z" /></svg>
)
export const BanIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-8 10a8 8 0 0 1 12.9-6.32L5.68 16.9A7.96 7.96 0 0 1 4 12Zm8 8a7.96 7.96 0 0 1-4.9-1.68L18.32 7.1A8 8 0 0 1 12 20Z" /></svg>
)
export const VoteIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 4.5 4.5 14h5v5.5h5V14h5L12 4.5Z" /></svg>
)
