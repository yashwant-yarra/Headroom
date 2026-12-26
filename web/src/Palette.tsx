import { useState, type ReactNode } from 'react'
import { categories, providers, services } from './services'
import type { Catalog, EngineKind, Kind, NodeParams } from './sim'
import { Glyph } from './Plate'

// Palette order follows a request's path: edge, routing, compute, data, outside.
const generic: EngineKind[] = ['client', 'cdn', 'gateway', 'loadbalancer', 'ratelimiter', 'server', 'cache', 'queue', 'pubsub', 'database', 'search', 'storage', 'external']

export type Item = { key: string; kind: Kind; label: string; idBase: string; section: string; category?: string; params: Partial<NodeParams> }

export function paletteItems(catalog: Catalog): Item[] {
  return [
    ...generic.map((k) => ({ key: k, kind: k, label: catalog[k].label ?? k, idBase: k, section: 'Generic', params: catalog[k] })),
    { key: 'group', kind: 'group', label: 'Group', idBase: 'group', section: 'Generic', params: { label: 'Group', width: 420, height: 260 } },
    ...services.map((s) => ({
      key: s.id,
      kind: s.kind,
      label: s.label,
      idBase: s.id.split('.')[1],
      section: s.provider,
      category: s.category,
      params: { ...s.params, service: s.id },
    })),
  ]
}

const behavesLike = (it: Item, catalog: Catalog) =>
  it.kind === 'group' ? 'a box to group components' : it.section === 'Generic' ? '' : `simulated as ${catalog[it.kind].label}`

export function Palette({ items, catalog, onAdd, children }: { items: Item[]; catalog: Catalog; onAdd: (it: Item) => void; children?: ReactNode }) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const provName = (id: string) => providers.find((p) => p.id === id)?.name ?? id
  const shown = q
    ? items.filter((it) => [it.label, it.category, provName(it.section), it.kind === 'group' ? 'group' : catalog[it.kind].label].some((t) => t?.toLowerCase().includes(q)))
    : items

  const button = (it: Item) => {
    const like = behavesLike(it, catalog)
    return (
      <button
        key={it.key}
        className="palette__item"
        draggable
        onDragStart={(e) => e.dataTransfer.setData('application/x-item', it.key)}
        onClick={() => onAdd(it)}
        title={`Add ${it.label}${like ? `, ${like}` : ''}`}
      >
        <Glyph kind={it.kind} />
        <span>{it.label}</span>
      </button>
    )
  }

  const sections = [{ id: 'Generic', name: 'Generic' }, ...providers.map((p) => ({ id: p.id, name: p.name }))]

  return (
    <nav className="palette" aria-label="Components">
      {children}
      <label className="palette__search">
        <span className="visually-hidden">Search components</span>
        <input type="search" placeholder="Search components" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {sections.map((sec) => {
        const its = shown.filter((it) => it.section === sec.id)
        if (!its.length) return null
        return (
          // key on q so sections reopen to their default when the search is cleared
          <details key={sec.id + (q ? ':q' : '')} className="palette__group" open={!!q || sec.id === 'Generic'}>
            <summary>
              {sec.name} <span className="palette__count">{its.length}</span>
            </summary>
            {sec.id === 'Generic'
              ? <div className="palette__items">{its.map(button)}</div>
              : categories.map((c) => {
                  const inCat = its.filter((it) => it.category === c)
                  return inCat.length ? (
                    <div key={c} className="palette__cat">
                      <h3>{c}</h3>
                      <div className="palette__items">{inCat.map(button)}</div>
                    </div>
                  ) : null
                })}
          </details>
        )
      })}
      {!shown.length && <p className="palette__empty">No components match “{query}”.</p>}
    </nav>
  )
}
