import type { CSSProperties } from 'react'
import type { Kind } from './sim'

// Plate is a white symbol on a colored square, like the service symbols on a road sign.
export function Plate({ path, color, size = 24, className = '' }: { path?: string; color: string; size?: number; className?: string }) {
  return (
    <span className={`glyph ${className}`} style={{ width: size, height: size, '--plate': color } as CSSProperties}>
      <svg width={size * 0.72} height={size * 0.72} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={path} />
      </svg>
    </span>
  )
}

const glyph: Record<Kind, string> = {
  client: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8c0-3.9 3.1-6 7-6s7 2.1 7 6',
  loadbalancer: 'M3 12h7m0 0 9-7m-9 7h9m-9 0 9 7M19 5h2M19 12h2M19 19h2',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h.01M7 17h.01',
  cache: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  queue: 'M3 6h4v12H3zM10 6h4v12h-4zM17 6h4v12h-4z',
  cdn: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3C9.5 5.5 8.2 8.5 8.2 12s1.3 6.5 3.8 9',
  gateway: 'M4 21V10l8-6 8 6v11M9 21v-6h6v6',
  ratelimiter: 'M3.5 17a8.5 8.5 0 0 1 17 0M12 17l4.5-5.5M3.5 20h17',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20',
  storage: 'M4 6h16l-2 14H6L4 6Zm0 0 1.5-2h13L20 6',
  external: 'M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18Z',
  pubsub: 'M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7.8 7.8a6 6 0 0 0 0 8.4M16.2 16.2a6 6 0 0 0 0-8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 19.1a10 10 0 0 0 0-14.2',
  group: 'M4 8V4h4M12 4h0M16 4h4v4M20 12v0M20 16v4h-4M12 20h0M8 20H4v-4M4 12v0',
}

export function Glyph({ kind, size }: { kind: Kind; size?: number }) {
  return <Plate path={glyph[kind]} color={`var(--k-${kind})`} size={size} className={kind === 'client' ? 'glyph--user' : ''} />
}
