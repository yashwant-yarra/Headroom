import { getApps, initializeApp, type FirebaseOptions } from '@firebase/app'
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from '@firebase/auth'
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, orderBy, query, serverTimestamp, startAfter, Timestamp,
  type QueryDocumentSnapshot,
} from '@firebase/firestore/lite'
import { MAX_DESIGN_NAME_LENGTH, MAX_SNAPSHOT_LENGTH, type Accounts, type DesignPage, type SavedDesign } from './accounts'
import { workspaceForSnapshot } from './navigation'

const PAGE_SIZE = 20
const DESIGN_ID = /^[a-zA-Z0-9]{20}$/

function readDesign(id: string, data: Record<string, unknown>): SavedDesign | null {
  const { name, snapshot, createdAt } = data
  if (typeof name !== 'string' || typeof snapshot !== 'string' || !(createdAt instanceof Timestamp)) return null
  return { id, name, snapshot, createdAt: createdAt.toDate(), workspace: workspaceForSnapshot(snapshot) }
}

export function connectAccounts(config: FirebaseOptions): Accounts {
  const app = getApps().find((candidate) => candidate.name === 'headroom') ?? initializeApp(config, 'headroom')
  const auth = getAuth(app)
  const db = getFirestore(app)
  const library = (uid: string) => {
    if (auth.currentUser?.uid !== uid) throw new Error('The active account changed.')
    return collection(db, 'headroomAccounts', uid, 'headroomDesigns')
  }

  const listDesigns = async (uid: string, cursor?: QueryDocumentSnapshot): Promise<DesignPage> => {
    const sorted = query(library(uid), orderBy('createdAt', 'desc'))
    const results = await getDocs(cursor ? query(sorted, startAfter(cursor), limit(PAGE_SIZE)) : query(sorted, limit(PAGE_SIZE)))
    const designs = results.docs.flatMap((saved) => {
      const design = readDesign(saved.id, saved.data())
      return design ? [{ id: design.id, name: design.name, createdAt: design.createdAt, workspace: design.workspace }] : []
    })
    const last = results.docs.at(-1)
    return { designs, next: results.size === PAGE_SIZE && last ? () => listDesigns(uid, last) : undefined }
  }

  return {
    watch: (onAccount) => onAuthStateChanged(auth, user => onAccount(user && {
      uid: user.uid, email: user.email, displayName: user.displayName,
    })),
    signIn: async () => {
      await signInWithPopup(auth, new GoogleAuthProvider())
    },
    signOut: () => signOut(auth),
    listDesigns,
    getDesign: async (uid, id) => {
      if (!DESIGN_ID.test(id)) return null
      const saved = await getDoc(doc(library(uid), id))
      return saved.exists() ? readDesign(saved.id, saved.data()) : null
    },
    saveDesign: async (uid, name, snapshot) => {
      const title = name.trim()
      if (!title || Array.from(title).length > MAX_DESIGN_NAME_LENGTH) throw new Error('Enter a design name.')
      if (!snapshot || snapshot.length > MAX_SNAPSHOT_LENGTH) throw new Error('This design is too large to save.')
      await addDoc(library(uid), { name: title, snapshot, createdAt: serverTimestamp() })
    },
    deleteDesign: async (uid, id) => {
      if (!DESIGN_ID.test(id)) throw new Error('Invalid design ID.')
      await deleteDoc(doc(library(uid), id))
    },
  }
}
