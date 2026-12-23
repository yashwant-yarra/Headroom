import type { Outage } from './sim'
import { timeText } from './time.ts'

export const MAX_OUTAGES = 10

// The three kinds of trouble the form offers, as the engine reads them.
export type Trouble = 'down' | 'lost' | 'slower'
export const troubleOf = (o: Outage): Trouble => (o.slower ?? 0) > 1 ? 'slower' : o.lost ? 'lost' : 'down'

// outageText says what an outage does, for example "Database is 5× slower from 20 s to 30 s".
export function outageText(o: Outage, label: string): string {
  const what = troubleOf(o)
  const how = what === 'slower' ? `is ${o.slower}× slower${o.lost ? ` and loses ${Math.round(o.lost * 100)}% of its capacity` : ''}` :
    what === 'lost' ? `loses ${Math.round(o.lost! * 100)}% of its capacity` : 'is down'
  return `${label} ${how} from ${timeText(o.atS)} to ${timeText(o.atS + o.forS)}`
}

// sameOutages reports whether two tests put a design through the same trouble.
export function sameOutages(a: Outage[] = [], b: Outage[] = []): boolean {
  const key = (o: Outage) => [o.node, o.atS, o.forS, o.lost ?? 0, o.slower ?? 0].join()
  return a.length === b.length && a.every((o, i) => key(o) === key(b[i]))
}
