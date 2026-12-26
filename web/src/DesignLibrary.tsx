import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  accountError, accountsUnconfigured, MAX_DESIGN_NAME_LENGTH, MAX_SNAPSHOT_LENGTH, useAccountSession,
  type Accounts, type CloudAccount, type DesignPage,
} from './accounts'
import { Icon, IconButton } from './icons'
import { savedDesignURL } from './navigation'

type LibraryButtonProps = {
  getSnapshot?: () => string
  suggestedName?: string
}

export function DesignLibrary(props: LibraryButtonProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {props.getSnapshot // in a workspace's bar, among other symbols
        ? <IconButton icon="folder" label="My designs" aria-haspopup="dialog" onClick={() => setOpen(true)} />
        : <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}><Icon name="folder" /> My designs</button>}
      {open && <LibraryDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

function LibraryDialog({ onClose, ...props }: LibraryButtonProps & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { session, retry } = useAccountSession()
  const [signingIn, setSigningIn] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  const signIn = async (service: Accounts) => {
    setError('')
    setSigningIn(true)
    try {
      await service.signIn()
    } catch (e) {
      setError(accountError(e, 'Could not sign in. Try again.'))
    } finally {
      setSigningIn(false)
    }
  }

  return (
    <dialog className="design-library" ref={dialog} aria-labelledby="design-library-title"
      onCancel={(event) => { event.preventDefault(); onClose() }}>
      <header className="design-library__header">
        <h2 id="design-library-title">My designs</h2>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </header>
      {session.status === 'loading' && <p role="status">Loading account settings…</p>}
      {session.status === 'unconfigured' && <p>{accountsUnconfigured}</p>}
      {session.status === 'failed' && (
        <section>
          <p role="alert">{session.message}</p>
          <IconButton icon="reset" label="Retry" look="raised" onClick={retry} />
        </section>
      )}
      {session.status === 'ready' && (
        session.account ? (
          <SavedDesigns key={session.account.uid} account={session.account} service={session.service} {...props} />
        ) : (
          <section>
            <p>Sign in with Google to save named versions of your designs and open them on any device.</p>
            <button type="button" className="btn btn--primary" disabled={signingIn} onClick={() => void signIn(session.service)}>
              {signingIn ? 'Signing in…' : 'Sign in with Google'}
            </button>
            {error && <p role="alert" className="error">{error}</p>}
          </section>
        )
      )}
    </dialog>
  )
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function SavedDesigns({ account, service, getSnapshot, suggestedName }: LibraryButtonProps & {
  account: CloudAccount
  service: Accounts
}) {
  const [name, setName] = useState(suggestedName ?? '')
  const [page, setPage] = useState<DesignPage | null>(null)
  const [listError, setListError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [action, setAction] = useState<'saving' | 'deleting' | 'signing-out' | 'loading-more' | null>(null)
  const [pendingDelete, setPendingDelete] = useState<DesignPage['designs'][number] | null>(null)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    service.listDesigns(account.uid).then(
      (result) => { if (active) setPage(result) },
      (error: unknown) => { if (active) setListError(accountError(error, 'Could not load your designs.')) },
    )
    return () => { active = false }
  }, [account.uid, service, refresh])

  const reload = () => {
    setListError('')
    setPendingDelete(null)
    setPage(null)
    setRefresh((version) => version + 1)
  }

  const loadMore = async () => {
    if (!page?.next || action) return
    setError('')
    setAction('loading-more')
    try {
      const next = await page.next()
      setPage({ designs: [...page.designs, ...next.designs], next: next.next })
    } catch (error) {
      setError(accountError(error, 'Could not load more designs. Try again.'))
    } finally {
      setAction(null)
    }
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const title = name.trim()
    if (!title || !getSnapshot || action) return
    setError('')
    setNotice('')
    const snapshot = getSnapshot()
    if (snapshot.length > MAX_SNAPSHOT_LENGTH) {
      setError('This design is too large to save.')
      return
    }
    setAction('saving')
    try {
      await service.saveDesign(account.uid, title, snapshot)
      setNotice(`Saved “${title}”.`)
      reload()
    } catch (e) {
      setError(accountError(e, 'Could not save your design. Try again.'))
    } finally {
      setAction(null)
    }
  }

  const signOut = async () => {
    setError('')
    setAction('signing-out')
    try {
      await service.signOut()
    } catch (e) {
      setError(accountError(e, 'Could not sign out. Try again.'))
      setAction(null)
    }
  }

  const removeDesign = async () => {
    if (!pendingDelete || action) return
    const { id, name: title } = pendingDelete
    setError('')
    setNotice('')
    setAction('deleting')
    try {
      await service.deleteDesign(account.uid, id)
      setPage((current) => current && {
        ...current,
        designs: current.designs.filter((design) => design.id !== id),
      })
      setPendingDelete(null)
      setNotice(`Deleted “${title}”.`)
    } catch (e) {
      setError(accountError(e, 'Could not delete your design. Try again.'))
    } finally {
      setAction(null)
    }
  }

  return (
    <section className="design-library__body">
      <section className="design-library__header">
        <p>{account.email || account.displayName || 'Signed in with Google'}</p>
        <IconButton icon="signOut" label="Sign out" disabled={action !== null} onClick={() => void signOut()} />
      </section>
      {getSnapshot && (
        <form className="design-library__form" onSubmit={(event) => void save(event)}>
          <label className="field">
            Design name
            <input maxLength={MAX_DESIGN_NAME_LENGTH} value={name} required onChange={(event) => setName(event.target.value)} />
          </label>
          <IconButton type="submit" icon="save" label={action === 'saving' ? 'Saving…' : 'Save a copy'} look="primary" disabled={!name.trim() || action !== null} />
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {listError ? (
        <section>
          <p role="alert" className="error">{listError}</p>
          <IconButton icon="reset" label="Retry" look="raised" onClick={reload} />
        </section>
      ) : page === null ? (
        <p role="status">Loading your designs…</p>
      ) : page.designs.length || page.next ? (
        <>
          {page.designs.length > 0 && (
            <ul className="design-library__list" aria-label="Saved designs">
              {page.designs.map((design) => (
                <li key={design.id}>
                  <div className="design-library__design">
                    <a href={savedDesignURL(design.id, design.workspace)}>
                      {design.name}{design.workspace === 'application' && <small className="design-library__workspace">Application Design</small>}
                    </a>
                    <time dateTime={design.createdAt.toISOString()}>{dateFormat.format(design.createdAt)}</time>
                  </div>
                  <IconButton icon="trash" label={`Delete ${design.name}`}
                    aria-expanded={pendingDelete?.id === design.id} disabled={action !== null}
                    onClick={() => { setError(''); setNotice(''); setPendingDelete(design) }} />
                  {pendingDelete?.id === design.id && (
                    <section className="design-library__confirm" aria-label="Confirm deletion">
                      <p>Permanently delete “{design.name}” from My designs?</p>
                      <IconButton icon="close" label="Cancel" look="raised" autoFocus disabled={action !== null}
                        onClick={() => { setError(''); setPendingDelete(null) }} />
                      <IconButton icon="trash" label={action === 'deleting' ? 'Deleting…' : 'Delete permanently'} look="hot" disabled={action !== null}
                        onClick={() => void removeDesign()} />
                    </section>
                  )}
                </li>
              ))}
            </ul>
          )}
          {page.next && <button type="button" className="btn" disabled={action !== null} onClick={() => void loadMore()}>
            <Icon name="down" size={16} /> {action === 'loading-more' ? 'Loading…' : 'Load older designs'}
          </button>}
        </>
      ) : (
        <p>{getSnapshot ? 'Saved copies will appear here.' : 'Open a design workspace to start saving designs.'}</p>
      )}
    </section>
  )
}
