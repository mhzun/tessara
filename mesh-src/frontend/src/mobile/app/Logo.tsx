import { useId } from 'react'

/** The mark: a broken ring, a core, one satellite — the shape the favicon uses. */
export function Logo({ size = 26 }: { size?: number }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id={`lg-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a78bfa" />
          <stop offset="0.55" stopColor="#4cc9f0" />
          <stop offset="1" stopColor="#f472b6" />
        </linearGradient>
      </defs>
      <circle
        cx="32"
        cy="32"
        r="19"
        fill="none"
        stroke={`url(#lg-${id})`}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray="86 34"
        transform="rotate(-32 32 32)"
      />
      <circle cx="32" cy="32" r="6.5" fill={`url(#lg-${id})`} />
      <circle cx="49" cy="16" r="3.2" fill={`url(#lg-${id})`} />
    </svg>
  )
}
