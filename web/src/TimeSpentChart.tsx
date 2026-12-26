import type { TimeSpent } from './sim'
import { ms } from './format'
import { shareText, timeRows } from './timeSpent'

// TimeSpentChart splits the average response time by component, and each part into working and waiting.
export function TimeSpentChart({ time, labelOf, onPick }: { time: TimeSpent; labelOf: (id: string) => string; onPick: (id: string) => void }) {
  const rows = timeRows(time, labelOf)
  if (!rows.length) return null
  return (
    <figure className="spent">
      <ul>
        {rows.map((r) => (
          <li key={r.id ?? r.name} title={`${r.name}: ${ms(r.workMs)} working, ${ms(r.waitMs)} waiting in line`}>
            {r.id ? <button className="linkish" onClick={() => onPick(r.id!)}>{r.name}</button> : <span>{r.name}</span>}
            <span className="spent__value"><strong>{shareText(r.share)}</strong> {ms(r.ms)}</span>
            <span className="spent__track">
              <span className="spent__work" style={{ width: `${r.workMs / r.ms * r.share * 100}%` }} />
              <span className="spent__wait" style={{ width: `${r.waitMs / r.ms * r.share * 100}%` }} />
            </span>
          </li>
        ))}
      </ul>
      <figcaption>
        <span className="key key--work">Working</span>
        <span className="key key--wait">Waiting in line</span>
      </figcaption>
    </figure>
  )
}
