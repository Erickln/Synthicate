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
export const SearchIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M10.5 3a7.5 7.5 0 0 1 5.96 12.05l4.25 4.24a1 1 0 0 1-1.42 1.42l-4.24-4.25A7.5 7.5 0 1 1 10.5 3Zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z" /></svg>
)
export const PencilIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M15.6 3.6a2 2 0 0 1 2.8 0l2 2a2 2 0 0 1 0 2.8L9.2 19.6a1 1 0 0 1-.46.26l-4.5 1.1a1 1 0 0 1-1.2-1.2l1.1-4.5a1 1 0 0 1 .26-.46L15.6 3.6Z" /></svg>
)
export const CheckIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M9.3 16.6 4.7 12a1 1 0 0 0-1.4 1.4l5.3 5.3a1 1 0 0 0 1.4 0L20.7 7.4A1 1 0 0 0 19.3 6L9.3 16.6Z" /></svg>
)
export const PlusIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 4a1 1 0 0 1 1 1v6h6a1 1 0 1 1 0 2h-6v6a1 1 0 1 1-2 0v-6H5a1 1 0 1 1 0-2h6V5a1 1 0 0 1 1-1Z" /></svg>
)
export const AlertIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 5a1 1 0 0 1 1 1v5a1 1 0 1 1-2 0V8a1 1 0 0 1 1-1Zm0 8.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z" /></svg>
)
export const PinIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M15.3 2.3a1 1 0 0 1 1.4 0l5 5a1 1 0 0 1-.36 1.65l-3.1 1.2-3.66 3.66.73 4.04a1 1 0 0 1-1.7.88L10 15.12l-5.3 5.3a1 1 0 0 1-1.4-1.42L8.6 13.7 5.03 10.1a1 1 0 0 1 .89-1.69l4.03.73 3.66-3.66 1.2-3.1a1 1 0 0 1 .5-.08Z" /></svg>
)
export const StarIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 2.5l2.9 5.9 6.5.95-4.7 4.58 1.1 6.47L12 17.35 6.2 20.4l1.1-6.47L2.6 9.35l6.5-.95L12 2.5Z" /></svg>
)
export const GripIcon = ({ className }: P) => (
  <svg {...base(className)}><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
)
export const SpeakerIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M11 5.1a1 1 0 0 0-1.64-.77L5.6 7.5H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2.6l3.76 3.17A1 1 0 0 0 11 18.9V5.1Zm4.54 2.4a1 1 0 0 0-.08 1.41 4.6 4.6 0 0 1 0 6.18 1 1 0 1 0 1.49 1.33 6.6 6.6 0 0 0 0-8.84 1 1 0 0 0-1.41-.08Z" /></svg>
)
export const MuteIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M11 5.1a1 1 0 0 0-1.64-.77L5.6 7.5H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2.6l3.76 3.17A1 1 0 0 0 11 18.9V5.1Zm5.7 3.2a1 1 0 0 0-1.4 1.4L17.6 12l-2.3 2.3a1 1 0 1 0 1.4 1.4L19 13.4l2.3 2.3a1 1 0 0 0 1.4-1.4L20.4 12l2.3-2.3a1 1 0 0 0-1.4-1.4L19 10.6l-2.3-2.3Z" /></svg>
)
export const QrIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M3 3h8v8H3V3Zm2 2v4h4V5H5Zm8-2h8v8h-8V3Zm2 2v4h4V5h-4ZM3 13h8v8H3v-8Zm2 2v4h4v-4H5Zm8-2h2v2h-2v-2Zm2 2h2v2h-2v-2Zm2-2h4v2h-4v-2Zm2 2h2v4h-2v-4Zm-6 2h2v4h-2v-4Zm2 2h4v2h-4v-2Z" /></svg>
)
export const RadioIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M5.6 5.6a1 1 0 0 1 0 1.4 7 7 0 0 0 0 9.9 1 1 0 1 1-1.4 1.4 9 9 0 0 1 0-12.7 1 1 0 0 1 1.4 0Zm12.8 0a9 9 0 0 1 0 12.7 1 1 0 0 1-1.4-1.4 7 7 0 0 0 0-9.9 1 1 0 0 1 1.4-1.4ZM8.5 8.5a1 1 0 0 1 0 1.4 3 3 0 0 0 0 4.2 1 1 0 1 1-1.4 1.4 5 5 0 0 1 0-7 1 1 0 0 1 1.4 0Zm7 0a5 5 0 0 1 0 7 1 1 0 0 1-1.4-1.4 3 3 0 0 0 0-4.2 1 1 0 0 1 1.4-1.4ZM12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z" /></svg>
)
export const UsersIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm-7 15c0-3 3.1-5 7-5s7 2 7 5v1H2v-1Zm15.5-6.9A3.5 3.5 0 1 0 16 5.3a5.97 5.97 0 0 1 0 6.4c.5.25 1 .4 1.5.4ZM18 14.2c1.9.8 3 2.4 3 4.8v1h-3v-1c0-2-.9-3.6-2.4-4.7.8-.1 1.6 0 2.4-.1Z" /></svg>
)
export const SlidersIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M7 3a1 1 0 0 1 1 1v1.2a3 3 0 0 1 0 5.6V20a1 1 0 1 1-2 0v-9.2a3 3 0 0 1 0-5.6V4a1 1 0 0 1 1-1Zm10 0a1 1 0 0 1 1 1v9.2a3 3 0 0 1 0 5.6V20a1 1 0 1 1-2 0v-1.2a3 3 0 0 1 0-5.6V4a1 1 0 0 1 1-1ZM7 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm10 8a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" /></svg>
)
export const RestartIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 4a8 8 0 1 1-7.75 10 1 1 0 1 1 1.94-.5A6 6 0 1 0 7.76 7.76L9 9H4V4l2.34 2.34A7.97 7.97 0 0 1 12 4Z" /></svg>
)
export const CopyIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M9 3h9a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-1v-2h1a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v1H6V6a3 3 0 0 1 3-3ZM6 8h9a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Zm0 2a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1H6Z" /></svg>
)
export const ListIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M3 6a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H4a1 1 0 0 1-1-1Zm0 5a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H4a1 1 0 0 1-1-1Zm1 4a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2H4Zm13-1.5a1 1 0 0 1 1.5-.87l3.5 2a1 1 0 0 1 0 1.74l-3.5 2A1 1 0 0 1 17 17.5v-4Z" /></svg>
)
/** Equalizer bars; they bounce while `playing` (respects reduced motion via CSS). */
export const MusicBars = ({ className, playing = true }: P & { playing?: boolean }) => (
  <svg {...base(className)} className={`${className ?? 'h-5 w-5'} ${playing ? 'eq-playing' : ''}`}>
    <rect className="eq-bar" x="3" y="6" width="4" height="14" rx="1.5" />
    <rect className="eq-bar" x="10" y="3" width="4" height="17" rx="1.5" />
    <rect className="eq-bar" x="17" y="9" width="4" height="11" rx="1.5" />
  </svg>
)
