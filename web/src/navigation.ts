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

// A share link's hash holds a packed design (d), a challenge somebody made (c), or a challenge and
// the visitor's own work on it.
export const linkedDesign = (hash: string) => new URLSearchParams(hash.slice(1)).get('d')
export const linkedChallenge = (hash: string) => new URLSearchParams(hash.slice(1)).get('c')

export const shareHash = (design: string | null, challenge: string | null = null) =>
  `#${[challenge && `c=${encodeURIComponent(challenge)}`, design && `d=${encodeURIComponent(design)}`].filter(Boolean).join('&')}`

export const challengeLink = (challenge: string) => SYSTEM_DESIGN_PATH + shareHash(null, challenge)

export const sameShare = (a: string, b: string) => linkedDesign(a) === linkedDesign(b) && linkedChallenge(a) === linkedChallenge(b)

// changesDesign reports whether moving between two addresses asks for something else that was shared.
export const changesDesign = (before: string, after: string) => !sameShare(new URL(before).hash, new URL(after).hash)

export function challengeURL(id: string): string {
  return `${SYSTEM_DESIGN_PATH}?${new URLSearchParams({ challenge: id })}`
}
