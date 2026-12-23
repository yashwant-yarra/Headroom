import type { Outage } from './sim'
import { MAX_OUTAGES, troubleOf, type Trouble } from './outages'

const amounts: Record<Trouble, Pick<Outage, 'lost' | 'slower'>> = { down: {}, lost: { lost: 0.5 }, slower: { slower: 5 } }
const clamp = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Number(v) || 0))

// OutageFields edits what goes wrong during a load test, one row per failure.
export function OutageFields({ outages, onChange, components, labelOf, durationS }: {
  outages: Outage[]
  onChange: (outages: Outage[]) => void
  components: string[] // ids that can fail
  labelOf: (id: string) => string
  durationS: number
}) {
  const set = (i: number, patch: Partial<Outage>) => onChange(outages.map((o, k) => k === i ? { ...o, ...patch } : o))
  const add = () => {
    const last = outages.at(-1)
    const atS = last ? Math.min(last.atS + last.forS + 5, durationS - 1) : Math.floor(durationS / 3)
    onChange([...outages, { node: last?.node ?? components[0], atS: Math.max(0, atS), forS: 10 }])
  }
  return (
    <fieldset className="inspector__group">
      <legend className="field__label">What goes wrong</legend>
      {outages.map((o, i) => {
        const trouble = troubleOf(o)
        return (
          <div key={i} className="outage" role="group" aria-label={`Failure ${i + 1}`}>
            <div className="row3">
              <label className="field">
                <span className="field__label">Component</span>
                <select value={o.node} onChange={(e) => set(i, { node: e.target.value })}>
                  {components.map((id) => <option key={id} value={id}>{labelOf(id)}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">What happens</span>
                <select value={trouble} onChange={(e) => set(i, { lost: undefined, slower: undefined, ...amounts[e.target.value as Trouble] })}>
                  <option value="down">Goes down</option>
                  <option value="slower">Slows down</option>
                  <option value="lost">Loses capacity</option>
                </select>
              </label>
            </div>
            <div className="row3">
              {trouble === 'slower' && (
                <label className="field">
                  <span className="field__label">Times slower</span>
                  <input type="number" min={1.1} max={100} step={1} value={o.slower} onChange={(e) => set(i, { slower: clamp(e.target.value, 1.1, 100) })} />
                </label>
              )}
              {trouble === 'lost' && (
                <label className="field">
                  <span className="field__label">Percent lost</span>
                  <input type="number" min={1} max={100} step={5} value={Math.round(o.lost! * 100)} onChange={(e) => set(i, { lost: clamp(e.target.value, 1, 100) / 100 })} />
                </label>
              )}
              <label className="field">
                <span className="field__label">At second</span>
                <input type="number" min={0} max={durationS} value={o.atS} onChange={(e) => set(i, { atS: clamp(e.target.value, 0, durationS) })} />
              </label>
              <label className="field">
                <span className="field__label">For seconds</span>
                <input type="number" min={1} max={durationS} value={o.forS} onChange={(e) => set(i, { forS: clamp(e.target.value, 1, durationS) })} />
              </label>
            </div>
            <button type="button" className="btn btn--quiet" onClick={() => onChange(outages.filter((_, k) => k !== i))} aria-label={`Remove failure ${i + 1}`}>Remove</button>
          </div>
        )
      })}
      {outages.some((o) => o.atS >= durationS) && <p className="field__hint" role="status">Every failure has to start before the test ends.</p>}
      {outages.some((o) => troubleOf(o) === 'slower') && <p className="field__hint">A slowed component also serves fewer requests: each one keeps it busy for longer.</p>}
      <button type="button" className="btn" onClick={add} disabled={!components.length || outages.length >= MAX_OUTAGES}>
        {outages.length ? 'Add another failure' : 'Add a failure'}
      </button>
    </fieldset>
  )
}
