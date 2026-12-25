// Small stroke icons for the toolbar (16 px grid, currentColor). Purely decorative: every button that uses
// one keeps its text label (visible, or visually hidden on narrow windows) as its accessible name.
import type { ReactNode } from 'react'

function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      className={`ti${className ? ` ${className}` : ''}`}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

/** The app's logo mark: a logic tile with a clock edge running through it (same art as the favicon). */
export function BrandMark() {
  return (
    <svg
      className="brand-mark"
      width="20"
      height="20"
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="brand-mark-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5b9bff" />
          <stop offset="1" stopColor="#2563eb" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="url(#brand-mark-g)" />
      <rect x="1.5" y="1.5" width="29" height="29" rx="7.5" fill="none" stroke="#fff" strokeOpacity=".18" />
      <path
        d="M6 21h5V11h5v10h5V11h5"
        fill="none"
        stroke="#fff"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export const UploadIcon = () => (
  <Icon>
    <path d="M8 10.5V2.5M4.75 5.75 8 2.5l3.25 3.25M2.75 10.5v1.75c0 .69.56 1.25 1.25 1.25h8c.69 0 1.25-.56 1.25-1.25V10.5" />
  </Icon>
)

export const LinkIcon = () => (
  <Icon>
    <path d="M6.75 9.25a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8" />
    <path d="M9.25 6.75a2.6 2.6 0 0 0-3.7 0l-2.2 2.2a2.6 2.6 0 0 0 3.7 3.7l.8-.8" />
  </Icon>
)

export const CheckIcon = () => (
  <Icon>
    <path d="m3.25 8.5 3 3 6.5-7" />
  </Icon>
)

export const StepIcon = () => (
  <Icon>
    <path d="M4 3.5v9l6-4.5z" fill="currentColor" />
    <path d="M12.25 3.5v9" />
  </Icon>
)

export const PlayIcon = () => (
  <Icon>
    <path d="M4.5 3v10l8-5z" fill="currentColor" />
  </Icon>
)

export const PauseIcon = () => (
  <Icon>
    <path d="M5 3.25v9.5M11 3.25v9.5" strokeWidth="2.4" />
  </Icon>
)

export const ResetIcon = () => (
  <Icon>
    <path d="M2.75 3.5v3.25H6" />
    <path d="M3.2 6.6A5 5 0 1 1 3.6 10.5" />
  </Icon>
)

export const FocusIcon = () => (
  <Icon>
    <path d="M2.75 6V3.75c0-.55.45-1 1-1H6M10 2.75h2.25c.55 0 1 .45 1 1V6M13.25 10v2.25c0 .55-.45 1-1 1H10M6 13.25H3.75c-.55 0-1-.45-1-1V10" />
  </Icon>
)

export const SlidersIcon = () => (
  <Icon>
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </Icon>
)

export const RewindIcon = () => (
  <Icon>
    <path d="M7.5 4 3 8l4.5 4zM13 4 8.5 8l4.5 4z" fill="currentColor" />
  </Icon>
)

export const ChevronIcon = () => (
  <Icon className="ti-chevron">
    <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
  </Icon>
)
