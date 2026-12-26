import type { ComponentProps } from 'react'

// Interface symbols, drawn with the same stroke as the component pictograms.
const paths = {
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z',
  add: 'M12 5v14M5 12h14',
  remove: 'M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  tune: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  split: 'M4 12h5c4 0 4-6 8-6h3M9 12c4 0 4 6 8 6h3M17 3l3 3-3 3M17 15l3 3-3 3',
  test: 'M4 20V4M4 20h16M8 15l4-5 3 3 5-7',
  ask: 'M5 5h14v11h-7l-5 4v-4H5V5ZM9 9.5h6M9 12.5h4',
  play: 'M8 5v14l11-7L8 5Z',
  pause: 'M8 5v14M16 5v14',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  up: 'm6 15 6-6 6 6',
  reset: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  folder: 'M3 6h6l2 2h10v11H3V6Z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  copy: 'M9 9h11v11H9ZM6 15H4V4h11v2',
  duplicate: 'M9 9h11v11H9ZM6 15H4V4h11v2M14.5 12v5M12 14.5h5',
  signOut: 'M10 4H5v16h5M14.5 8l4 4-4 4M18 12H9.5',
  back: 'm15 6-6 6 6 6',
  tidy: 'M3 4h6v5H3ZM3 15h6v5H3ZM15 9.5h6v5h-6ZM9 6.5h3v11H9M12 12h3',
  flag: 'M6 21V4h13l-3.5 4.5L19 13H6',
  pin: 'M9 4h6l-1 6 3.5 3.5h-11L10 10 9 4ZM12 13.5V20',
  unpin: 'M9 4h6l-1 6 3.5 3.5h-11L10 10 9 4ZM12 13.5V20M4 4l16 16',
  download: 'M12 4v11M7 10.5l5 5 5-5M4 20h16',
  upload: 'M12 16V5M7 9.5l5-5 5 5M4 20h16',
  save: 'M4 4h12l4 4v12H4ZM8 4v5h7V4M7.5 20v-6h9v6',
  file: 'M6 3h8l5 5v13H6ZM14 3v5h5',
  report: 'M6 3h8l5 5v13H6ZM14 3v5h5M9.5 13h6M9.5 17h4',
  image: 'M4 5h16v14H4ZM4 16l5-5 4 4 2-2 5 5M15.5 9h.01',
  examples: 'M4 4h16v5H4ZM4 13h7v7H4ZM15 13h5v7h-5Z',
  trophy: 'M8 4h8v6a4 4 0 0 1-8 0V4ZM8 6H4c0 3 1.5 4.5 4.5 5M16 6h4c0 3-1.5 4.5-4.5 5M12 14v5M8 20h8',
  spike: 'M13 3 5 14h6l-1 7 8-11h-6l1-7Z',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5',
  external: 'M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9',
  stop: 'M6 6h12v12H6Z',
  edit: 'M4 20l1-4L16 5l3 3L8 19l-4 1Z',
  servers: 'M4 4h16v6H4ZM4 14h16v6H4ZM8 7h.01M8 17h.01',
  flow: 'M3 5h7v5H3ZM14 14h7v5h-7ZM10 7.5h7.5V14',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17',
}

export type IconName = keyof typeof paths

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth={name === 'more' ? 3 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  )
}

// IconButton is a button that shows only a symbol. label names it for screen readers and in its tooltip.
export function IconButton({ icon, label, size, look = 'bare', ...props }: {
  icon: IconName
  label: string
  size?: number
  look?: 'bare' | 'raised' | 'primary' | 'hot'
} & Omit<ComponentProps<'button'>, 'className'>) {
  return <button type="button" className={`btn btn--icon${look === 'raised' ? '' : ` btn--${look}`}`} aria-label={label} title={label} {...props}><Icon name={icon} size={size} /></button>
}

// Mark is the pair of arrows from a height-limit sign, under the bridge they measure to.
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="6" fill="var(--line)" />
      <path d="M5 5.5h22v4H5z M10.5 11.5h11L16 17z M10.5 26.5h11L16 21z" fill="var(--ink)" />
    </svg>
  )
}
