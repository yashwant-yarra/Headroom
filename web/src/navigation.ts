export const SYSTEM_DESIGN_PATH = '/system-design'

export function exampleURL(id: string): string {
  return `${SYSTEM_DESIGN_PATH}?${new URLSearchParams({ example: id })}`
}

export function savedDesignURL(id: string): string {
  return `${SYSTEM_DESIGN_PATH}?${new URLSearchParams({ design: id })}`
}

export function systemDesignURL({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): string | null {
  const isLegacyShare = pathname === '/' && new URLSearchParams(hash.slice(1)).has('d')
  return pathname === SYSTEM_DESIGN_PATH || isLegacyShare ? SYSTEM_DESIGN_PATH + search + hash : null
}
