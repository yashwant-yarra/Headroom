import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import type { DropdownMenu as DropdownMenuType, DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { Icon, IconButton, Mark, type IconName } from './icons'
import { APPLICATION_DESIGN_PATH, SYSTEM_DESIGN_PATH } from './navigation'
import { useCompact } from './useCompact'

// The pieces both workspaces share: the bar along the top, and on a phone the sheet under the
// canvas and the buttons that open it.

export type MenuOption = DropdownMenuOption

type MenuProps = {
  label: string
  icon: IconName
  named?: boolean // shows the label beside the symbol
  items: MenuOption[]
  align?: 'start' | 'end'
  placement?: 'below' | 'above'
  hot?: boolean
}

export function Menu({ label, icon, named, items, align = 'end', placement = 'below', hot }: MenuProps) {
  const [open, setOpen] = useState(false)
  // The menu's own code is large, so its button shows first and the rest follows.
  const [DropdownMenu, setDropdownMenu] = useState<typeof DropdownMenuType>()
  const fetchMenu = () => import('@astryxdesign/core/DropdownMenu').then((m) => setDropdownMenu(() => m.DropdownMenu), () => setOpen(false))
  useEffect(() => void fetchMenu(), [])
  const button = (trigger: ComponentProps<'button'>) => (
    named ? <button type="button" className="btn" {...trigger}><Icon name={icon} /> {label}</button>
      : <IconButton icon={icon} label={label} look={hot ? 'hot' : 'bare'} {...trigger} />
  )
  if (!DropdownMenu) return button({ 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => { setOpen(true); void fetchMenu() } })
  return (
    <DropdownMenu items={items} alignment={align} placement={placement} menuWidth={248} menuMaxHeight={560}
      isMenuOpen={open} onOpenChange={setOpen} renderTrigger={button} />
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
  const other = workspace === 'system' ? { label: 'Application Design', icon: 'flow' as const, href: APPLICATION_DESIGN_PATH } : { label: 'System Design', icon: 'servers' as const, href: SYSTEM_DESIGN_PATH }
  const themeIcon = theme === 'light' ? 'moon' : 'sun'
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
          <IconButton icon="undo" label="Undo" title="Undo (Ctrl+Z)" onClick={history.undo} disabled={!history.canUndo} />
          <IconButton icon="redo" label="Redo" title="Redo (Ctrl+Shift+Z)" onClick={history.redo} disabled={!history.canRedo} />
        </div>
        {compact ? (
          <>
            {library}
            <Menu label="Menu" icon="more" items={[
              ...starts,
              { type: 'divider' },
              ...(onShare ? [{ label: 'Copy share link', icon: <Icon name="link" />, onClick: onShare }] : []),
              ...file,
              { type: 'divider' },
              { label: other.label, icon: <Icon name={other.icon} />, href: other.href },
              { label: themeLabel, icon: <Icon name={themeIcon} />, onClick: onToggleTheme },
            ]} />
          </>
        ) : (
          <>
            {starts.length === 1 && 'href' in starts[0] && starts[0].href
              ? <a className="btn" href={starts[0].href}>{starts[0].icon as ReactNode} {starts[0].label}</a>
              : <Menu label="Examples" icon="examples" named items={starts.flatMap((option): MenuOption[] => 'items' in option && option.items && 'label' in option
                ? [{ type: 'section', title: String(option.label), items: option.items.filter((item) => 'label' in item) }] : [option])} />}
            <Menu label="File" icon="file" items={file} />
            {onShare && <IconButton icon="link" label="Copy share link" onClick={onShare} />}
            {library}
            <IconButton icon={themeIcon} label={themeLabel} onClick={onToggleTheme} />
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
      <IconButton icon={tall ? 'down' : 'up'} label={tall ? 'Show less' : 'Show more'} onClick={() => setTall(!tall)} />
      <IconButton icon="close" label={`Close ${title}`} onClick={onClose} />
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
