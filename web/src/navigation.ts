export const SYSTEM_DESIGN_PATH = '/system-design'
export const APPLICATION_DESIGN_PATH = '/application-design'
export const APPLICATION_SNAPSHOT_PREFIX = 'headroom-app:1:'

export function workspaceForSnapshot(snapshot: string): 'system' | 'application' {
  return snapshot.startsWith(APPLICATION_SNAPSHOT_PREFIX) ? 'application' : 'system'
}

export function exampleURL(id: string): string {
  return `${SYSTEM_DESIGN_PATH}?${new URLSearchParams({ example: id })}`
}

export function savedDesignURL(id: string, workspace?: 'system' | 'application'): string {
  const path = workspace === 'application' ? APPLICATION_DESIGN_PATH : SYSTEM_DESIGN_PATH
  return `${path}?${new URLSearchParams({ design: id })}`
}

export function systemDesignURL({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): string | null {
  const isLegacyShare = pathname === '/' && new URLSearchParams(hash.slice(1)).has('d')
  return pathname === SYSTEM_DESIGN_PATH || isLegacyShare ? SYSTEM_DESIGN_PATH + search + hash : null
}

export function challengeURL(id: string): string {
  return `${SYSTEM_DESIGN_PATH}?${new URLSearchParams({ challenge: id })}`
}
