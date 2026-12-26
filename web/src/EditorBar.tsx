import { useState, type ReactNode } from 'react'
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { Icon, Mark, type IconName } from './icons'
import { APPLICATION_DESIGN_PATH, SYSTEM_DESIGN_PATH } from './navigation'
import { useCompact } from './useCompact'

// The pieces both workspaces share: the bar along the top, and on a phone the sheet under the
// canvas and the buttons that open it.

export type MenuOption = DropdownMenuOption

export function Menu({ label, icon, items, align = 'end', placement = 'below', hot }: {
  label: string
  icon?: IconName // shows only the symbol; the label names it
  items: MenuOption[]
  align?: 'start' | 'end'
  placement?: 'below' | 'above'
  hot?: boolean
}) {
  return (
    <DropdownMenu items={items} alignment={align} placement={placement} menuWidth={248} menuMaxHeight={560}
      renderTrigger={(trigger) => (
        <button type="button" className={`btn${icon ? ' btn--icon btn--bare' : ''}${hot ? ' btn--hot' : ''}`} aria-label={icon && label} title={icon && label} {...trigger}>
          {icon ? <Icon name={icon} /> : <>{label} <Icon name="down" size={14} /></>}
        </button>
      )} />
  )
}

export function EditorBar({ workspace, status, history, starts, file, onShare, library, theme, onToggleTheme }: {
  workspace: 'system' | 'application'
  status?: { title?: string; note: string }
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void }
  starts: MenuOption[] // examples and other places to start from
  file: MenuOption[]
  onShare?: () => void
  library: ReactNode
  theme: 'light' | 'dark'
  onToggleTheme: () => void
}) {
  const compact = useCompact()
  const other = workspace === 'system' ? { label: 'Application Design', href: APPLICATION_DESIGN_PATH } : { label: 'System Design', href: SYSTEM_DESIGN_PATH }
  const themeLabel = `Switch to ${theme === 'light' ? 'dark' : 'light'} theme`
  return (
    <header className="topbar">
      <h1 className="wordmark"><a className="wordmark__home" href="/" aria-label="Headroom home"><Mark /><span>Headroom</span></a></h1>
      {!compact && (
        <nav className="workspaces" aria-label="Workspace">
          <a href={SYSTEM_DESIGN_PATH} aria-current={workspace === 'system' ? 'page' : undefined}>System Design</a>
          <a href={APPLICATION_DESIGN_PATH} aria-current={workspace === 'application' ? 'page' : undefined}>Application Design</a>
        </nav>
      )}
      {status && <p className="tagline">{status.title && <strong>{status.title}</strong>} {status.note}</p>}
      <div className="topbar__actions">
        <div className="topbar__pair">
          <button type="button" className="btn btn--icon btn--bare" title="Undo (Ctrl+Z)" aria-label="Undo" onClick={history.undo} disabled={!history.canUndo}><Icon name="undo" /></button>
          <button type="button" className="btn btn--icon btn--bare" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" onClick={history.redo} disabled={!history.canRedo}><Icon name="redo" /></button>
        </div>
        {compact ? (
          <>
            {library}
            <Menu label="Menu" icon="more" items={[
              ...starts,
              { type: 'divider' },
              ...(onShare ? [{ label: 'Copy share link', onClick: onShare }] : []),
              ...file,
              { type: 'divider' },
              { label: other.label, href: other.href },
              { label: themeLabel, onClick: onToggleTheme },
            ]} />
          </>
        ) : (
          <>
            {starts.length === 1 && 'href' in starts[0] && starts[0].href
              ? <a className="btn" href={starts[0].href}>{starts[0].label}</a>
              : <Menu label="Examples" items={starts.flatMap((option): MenuOption[] => 'items' in option && option.items && 'label' in option
                ? [{ type: 'section', title: String(option.label), items: option.items.filter((item) => 'label' in item) }] : [option])} />}
            <Menu label="File" items={file} />
            {onShare && <button type="button" className="btn" onClick={onShare}>Copy share link</button>}
            {library}
            <button type="button" className="btn btn--icon btn--bare" aria-label={themeLabel} title={themeLabel} onClick={onToggleTheme}>
              <Icon name={theme === 'light' ? 'moon' : 'sun'} />
            </button>
          </>
        )}
      </div>
    </header>
  )
}

export type Sheet = 'add' | 'panel' | null

// useSheet says what is open under the canvas on a phone. On a wide screen everything is always open.
export function useSheet() {
  const [sheet, setSheet] = useState<Sheet>(null)
  const [tall, setTall] = useState(false)
  return { sheet, setSheet, tall, setTall }
}

export function SheetBar({ title, tall, setTall, onClose }: { title: string; tall: boolean; setTall: (tall: boolean) => void; onClose: () => void }) {
  return (
    <div className="sheet-bar">
      <h2>{title}</h2>
      <button type="button" className="btn btn--icon btn--bare" aria-label={tall ? 'Show less' : 'Show more'} onClick={() => setTall(!tall)}><Icon name={tall ? 'down' : 'up'} /></button>
      <button type="button" className="btn btn--icon btn--bare" aria-label={`Close ${title}`} onClick={onClose}><Icon name="close" /></button>
    </div>
  )
}

export function Dock({ items }: { items: { label: string; icon: IconName; open: boolean; onClick: () => void }[] }) {
  return (
    <nav className="dock" aria-label="Tools">
      {items.map((item) => (
        <button key={item.label} type="button" aria-expanded={item.open} onClick={item.onClick}>
          <Icon name={item.icon} size={20} />
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  )
}
