import { useState } from 'react'
import { Icon } from './icons'
import { DurationInput } from './DurationInput'
import type { Profile } from './sim'
import { fmt } from './format'
import { timeText } from './time'
import { DAY, parseTraffic } from './traffic'

type Shape = Profile['type']

const shapes: { type: Shape; name: string; hint: string }[] = [
  { type: 'ramp', name: 'Ramp up', hint: 'Grow traffic steadily to find where it breaks.' },
  { type: 'spike', name: 'Spike', hint: 'Hold the start rate, burst to the peak, then drop back.' },
  { type: 'soak', name: 'Steady', hint: 'Hold the peak rate the whole time.' },
  { type: 'day', name: 'Day', hint: 'Rise from the quietest hour to the busiest and back, at real speed.' },
  { type: 'custom', name: 'Your own', hint: 'Replay traffic you recorded. Paste it or pick a CSV file: a time and a number of requests on each line.' },
]

// TrafficFields edits the traffic of a load test. onChange gets only what changed.
export function TrafficFields({ profile, onChange }: { profile: Profile; onChange: (patch: Partial<Profile>) => void }) {
  const num = (v: string) => Math.min(1e6, Math.max(0, Number(v) || 0))
  const { type } = profile
  const pick = (next: Shape) => {
    if (next === type) return
    const longer = next === 'day' ? { durationS: DAY, startRps: profile.startRps || Math.round(profile.peakRps / 5) } : {}
    onChange({ type: next, ...(type === 'day' || type === 'custom' ? { durationS: 60 } : {}), ...longer })
  }
  const day = type === 'day'
  return (
    <>
      <fieldset className="shape">
        <legend className="field__label">Traffic shape</legend>
        {shapes.map((s) => (
          <label key={s.type} className={`shape__opt${type === s.type ? ' shape__opt--on' : ''}`}>
            <input type="radio" name="shape" checked={type === s.type} onChange={() => pick(s.type)} />
            <span>{s.name}</span>
          </label>
        ))}
        <p className="field__hint">{shapes.find((s) => s.type === type)?.hint}</p>
      </fieldset>
      {type === 'custom' ? <Recorded profile={profile} onChange={onChange} /> : (
        <div className="row3">
          {type !== 'soak' && (
            <label className="field">
              <span className="field__label">{day ? 'Quietest req/s' : 'Start req/s'}</span>
              <input type="number" min={0} value={profile.startRps} onChange={(e) => onChange({ startRps: num(e.target.value) })} />
            </label>
          )}
          <label className="field">
            <span className="field__label">{day ? 'Busiest req/s' : 'Peak req/s'}</span>
            <input type="number" min={0} max={1e6} value={profile.peakRps} onChange={(e) => onChange({ peakRps: num(e.target.value) })} />
          </label>
          <DurationInput key={type} label="Length" min={1} max={DAY} seconds={profile.durationS} onChange={(durationS) => onChange({ durationS })} />
        </div>
      )}
    </>
  )
}

const counted = [{ per: 1, name: 'second' }, { per: 60, name: 'minute' }, { per: 3600, name: 'hour' }]

function Recorded({ profile, onChange }: { profile: Profile; onChange: (patch: Partial<Profile>) => void }) {
  const [text, setText] = useState('')
  const [per, setPer] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const read = (nextText: string, nextPer: number) => {
    setText(nextText)
    setPer(nextPer)
    try {
      const { points, low, peak, durationS } = parseTraffic(nextText, nextPer, DAY)
      onChange({ points, startRps: low, peakRps: peak, durationS })
      setError(null)
    } catch (e) {
      onChange({ points: undefined })
      setError(nextText.trim() ? (e as Error).message : null)
    }
  }
  const upload = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 5e6) setError('That file is over 5 MB. Export one day of traffic.')
    else read(await file.text(), per)
  }
  const { points } = profile
  return (
    <div className="recorded">
      <label className="field">
        <span className="field__label">Recorded traffic</span>
        <textarea rows={4} spellCheck={false} value={text.length > 20000 ? `${text.slice(0, 20000)}…` : text} placeholder={'time,requests\n00:00,120\n00:05,135'}
          onChange={(e) => read(e.target.value, per)} />
      </label>
      <div className="row3">
        <label className="field">
          <span className="field__label">Requests per</span>
          <select value={per} onChange={(e) => read(text, Number(e.target.value))}>
            {counted.map((c) => <option key={c.per} value={c.per}>{c.name}</option>)}
          </select>
        </label>
        <label className="btn btn--icon recorded__file" title="Choose a file">
          <Icon name="upload" />
          <input type="file" aria-label="Choose a file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="visually-hidden" onChange={(e) => {
            void upload(e.target.files?.[0])
            e.target.value = ''
          }} />
        </label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {points && <Preview points={points} />}
    </div>
  )
}

function Preview({ points }: { points: [number, number][] }) {
  const length = points[points.length - 1][0]
  const peak = Math.max(...points.map((p) => p[1]), 1e-9)
  const low = Math.min(...points.map((p) => p[1]))
  return (
    <figure className="chart">
      <svg viewBox="0 0 290 60" role="img" aria-label="Requests per second in the recorded traffic">
        <polyline className="chart__served" points={points.map(([t, rps]) => `${(t / length * 290).toFixed(1)},${(58 - rps / peak * 54).toFixed(1)}`).join(' ')} />
      </svg>
      <figcaption>{points.length.toLocaleString('en-US')} points over {timeText(length)}, from {fmt(low)} to {fmt(peak)} req/s</figcaption>
    </figure>
  )
}
