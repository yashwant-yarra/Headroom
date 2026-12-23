export const units = [{ name: 's', seconds: 1 }, { name: 'min', seconds: 60 }, { name: 'h', seconds: 3600 }] as const

// timeText writes seconds the way people say them: "45 s", "1 min 30 s", "13 h 5 min".
export function timeText(seconds: number): string {
  if (seconds < 60) return `${+seconds.toFixed(1)} s`
  const total = Math.round(seconds)
  const parts: [number, string][] = [[Math.floor(total / 3600), 'h'], [Math.floor(total / 60) % 60, 'min'], [total % 60, 's']]
  return parts.filter(([n]) => n > 0).slice(0, 2).map(([n, unit]) => `${n} ${unit}`).join(' ')
}
