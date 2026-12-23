import { useState } from 'react'
import { units } from './time'

// DurationInput edits a number of seconds in whichever unit suits it.
export function DurationInput({ label, seconds, min = 0, max, onChange }: {
  label: string
  seconds: number
  min?: number
  max: number
  onChange: (seconds: number) => void
}) {
  const [chosen, setUnit] = useState<number>()
  const unit = chosen ?? (seconds >= 7200 ? 3600 : seconds >= 600 ? 60 : 1)
  return (
    <div className="field" role="group" aria-label={label}>
      <span className="field__label">{label}</span>
      <div className="duration">
        <input type="number" aria-label={label} min={0} step={unit === 1 ? 1 : 'any'} value={+(seconds / unit).toFixed(2)}
          onChange={(e) => onChange(Math.min(max, Math.max(min, (Number(e.target.value) || 0) * unit)))} />
        <select aria-label={`${label}: unit`} value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
          {units.map((u) => <option key={u.name} value={u.seconds}>{u.name}</option>)}
        </select>
      </div>
    </div>
  )
}
