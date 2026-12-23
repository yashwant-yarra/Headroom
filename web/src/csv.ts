// parseRows splits pasted or uploaded table text into cells. It takes commas, semicolons or tabs,
// whichever the first line uses, and quoted cells. Blank lines and lines starting with # are skipped.
export function parseRows(text: string): { line: number; cells: string[] }[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const first = lines.find((l) => l.trim() && !l.startsWith('#')) ?? ''
  const separator = ['\t', ';', ','].find((s) => first.includes(s)) ?? ','
  return lines.flatMap((l, i) => l.trim() && !l.startsWith('#') ? [{ line: i + 1, cells: splitLine(l, separator) }] : [])
}

function splitLine(line: string, separator: string): string[] {
  const cells = ['']
  let quoted = false
  for (const ch of line) {
    if (ch === '"') quoted = !quoted
    else if (ch === separator && !quoted) cells.push('')
    else cells[cells.length - 1] += ch
  }
  return cells.map((c) => c.trim())
}

// numberOf reads a cell such as "1,200", "35 ms" or "2.5%" as its leading number, or NaN.
export function numberOf(cell: string | undefined): number {
  const m = /^([-+]?(?:\d[\d,]*)?\.?\d*(?:e[-+]?\d+)?)\s*[a-zµ%/]*$/i.exec(cell ?? '')
  return m && /\d/.test(m[1]) ? Number(m[1].replaceAll(',', '')) : NaN
}
