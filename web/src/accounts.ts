import type { FirebaseOptions } from '@firebase/app'
import { useEffect, useState } from 'react'

export type CloudAccount = { uid: string; email: string | null; displayName: string | null }
export type SavedDesign = { id: string; name: string; snapshot: string; createdAt: Date; workspace: 'system' | 'application' }
export type DesignPage = {
  designs: Omit<SavedDesign, 'snapshot'>[]
  next?: () => Promise<DesignPage>
}
export const MAX_SNAPSHOT_LENGTH = 200_000
export const MAX_DESIGN_NAME_LENGTH = 80

export type Accounts = {
  watch: (onAccount: (account: CloudAccount | null) => void) => () => void
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  listDesigns: (uid: string) => Promise<DesignPage>
  getDesign: (uid: string, id: string) => Promise<SavedDesign | null>
  saveDesign: (uid: string, name: string, snapshot: string) => Promise<void>
  deleteDesign: (uid: string, id: string) => Promise<void>
}

let service: Promise<Accounts | null> | undefined
const apiUnavailable = import.meta.env.DEV
  ? 'The local Go API could not be reached. Start Headroom with make dev or npm run dev, then retry.'
  : 'The account service could not be reached. Try again in a moment.'
export const accountsUnconfigured = import.meta.env.DEV
  ? 'The Go API is running. Set the Firebase web app values on the server to enable sign-in.'
  : 'Cloud accounts are unavailable on this deployment. You can still use browser autosave in the simulator.'

export function loadAccounts(): Promise<Accounts | null> {
  service ??= fetch('/api/account-config')
    .catch(() => { throw new Error(apiUnavailable) })
    .then(async (response) => {
      if (response.status === 204) return null
      if (response.status >= 500 || (import.meta.env.DEV && response.status === 404)) throw new Error(apiUnavailable)
      if (!response.ok) throw new Error('Could not load account settings.')
      const config: FirebaseOptions = await response.json()
      const { connectAccounts } = await import('./firebaseAccounts')
      return connectAccounts(config)
    }).catch((error: unknown) => {
      service = undefined
      throw error
    })
  return service
}

type AccountSession =
  | { status: 'loading' | 'unconfigured' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; service: Accounts; account: CloudAccount | null }

export function useAccountSession() {
  const [session, setSession] = useState<AccountSession>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    let unsubscribe: (() => void) | undefined
    loadAccounts().then((service) => {
      if (!active) return
      if (!service) {
        setSession({ status: 'unconfigured' })
        return
      }
      unsubscribe = service.watch((account) => {
        if (active) setSession({ status: 'ready', service, account })
      })
    }).catch((error: unknown) => {
      if (active) setSession({ status: 'failed', message: error instanceof Error && error.message === apiUnavailable
        ? apiUnavailable : 'Could not load account settings. Try again.' })
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [attempt])
  const retry = () => {
    setSession({ status: 'loading' })
    setAttempt((current) => current + 1)
  }
  return { session, retry }
}

export function accountError(error: unknown, fallback: string): string {
  const code = typeof error === 'object' && error && 'code' in error ? error.code : null
  switch (code) {
    case 'auth/popup-blocked': return 'Allow pop-ups for Headroom and try again.'
    case 'auth/popup-closed-by-user': return 'The sign-in window closed. You can try again.'
    case 'auth/unauthorized-domain': return 'Google sign-in is unavailable on this address. Check the Firebase authorized domains.'
    case 'auth/operation-not-allowed': return 'Google sign-in is disabled in this Firebase project.'
    case 'permission-denied': return 'Your account could not access this design library.'
    case 'unavailable':
    case 'auth/network-request-failed': return 'The account service could not be reached. Check your connection and try again.'
    default: return fallback
  }
}
