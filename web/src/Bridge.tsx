import { useState, type CSSProperties } from 'react'
import { bridge, type Bay } from './bridgeModel'
import { Icon } from './icons'
import { heat } from './load'
import { exampleURL } from './navigation'
import { Glyph } from './Plate'

const MAX_SERVERS = 12

// Bridge is a small system to overload. Each component is a truck, the bridge is its limit, and the
// gap between the two is its headroom.
export function Bridge() {
  const [rps, setRps] = useState(750)
  const [servers, setServers] = useState(3)
  const { bays, first, served, failing } = bridge(rps, servers)
  return (
    <section className="bridge" aria-label="Try it: put a small system under load">
      <ul className="bridge__scene">
        {bays.map((bay) => <Truck key={bay.kind} bay={bay} count={bay.kind === 'server' ? servers : 1} />)}
      </ul>
      <div className="bridge__controls">
        <label className="bridge__traffic">
          <span>Traffic</span>
          <input type="range" min={100} max={3000} step={50} value={rps} aria-valuetext={`${rps} requests per second`}
            onChange={(e) => setRps(Number(e.target.value))} />
          <output>{rps.toLocaleString('en-US')} req/s</output>
        </label>
        <div className="bridge__servers" role="group" aria-label="App servers">
          <span>App servers</span>
          <button type="button" className="btn btn--icon" aria-label="Remove an app server" disabled={servers === 1} onClick={() => setServers(servers - 1)}><Icon name="remove" /></button>
          <output>{servers}</output>
          <button type="button" className="btn btn--icon" aria-label="Add an app server" disabled={servers === MAX_SERVERS} onClick={() => setServers(servers + 1)}><Icon name="add" /></button>
        </div>
        <dl className="bridge__result">
          <div><dt>Served</dt><dd>{Math.round(served).toLocaleString('en-US')} req/s</dd></div>
          <div className={failing > 0 ? 'bridge__failing' : undefined}><dt>Failing</dt><dd>{failing > 0 ? `${Math.max(1, Math.round(failing * 100))}%` : '0%'}</dd></div>
        </dl>
      </div>
      <p className="bridge__verdict">
        <span aria-live="polite">{verdict(first, rps)}</span>{' '}
        <a href={exampleURL('read-heavy-cache')}>Open this design in the simulator</a>
      </p>
    </section>
  )
}

function verdict({ kind, fullAt }: Bay, rps: number) {
  const at = `${fullAt.toLocaleString('en-US')} req/s`
  if (kind === 'database') {
    return rps > fullAt ? `The database filled at ${at}. More app servers won’t help now.` : `The database fills first now, at ${at}.`
  }
  return rps > fullAt ? `The app servers filled at ${at}. Add another.` : `The app servers fill first, at ${at}.`
}

function Truck({ bay, count }: { bay: Bay; count: number }) {
  const state = heat(bay.util)
  return (
    <li className={`bay bay--${state}${bay.util > 0.88 ? ' bay--tight' : ''}`} style={{ '--load': Math.min(bay.util, 1) } as CSSProperties}>
      <p className="bay__sign">
        <strong>{state === 'over' ? 'Full' : `${Math.floor((1 - bay.util) * 100)}%`}</strong>
        <span>{state === 'over' ? 'no headroom' : 'headroom'}</span>
      </p>
      <div className="bay__way" aria-hidden>
        <span className="bay__gap" />
        <span className="bay__load" />
        <span className="bay__truck"><Glyph kind={bay.kind} size={30} /></span>
      </div>
      <p className="bay__name">{bay.name}{count > 1 && ` ×${count}`}</p>
    </li>
  )
}
