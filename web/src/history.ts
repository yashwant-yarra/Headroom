import { useEffect, useRef, useState } from 'react'

// useSnapshotHistory keeps undo/redo as serialized snapshots. Snapshots must drop
// selection and drag state, so equal strings mean nothing really changed.
// restore applies a snapshot and returns false if it can't be read.
export function useSnapshotHistory(snapshot: string, paused: boolean, restore: (snapshot: string) => boolean) {
  const history = useRef({ past: [] as string[], future: [] as string[], current: '' })
  const [can, setCan] = useState({ undo: false, redo: false })
  const sync = () => setCan({ undo: history.current.past.length > 0, redo: history.current.future.length > 0 })
  const record = (next: string) => {
    const h = history.current
    if (next === h.current) return
    if (h.current) h.past = [...h.past, h.current].slice(-100)
    h.future = []
    h.current = next
    sync()
  }

  useEffect(() => {
    if (paused) return
    const timer = setTimeout(() => record(snapshot), 300)
    return () => clearTimeout(timer)
  }, [snapshot, paused]) // eslint-disable-line react-hooks/exhaustive-deps

  const travel = (from: 'past' | 'future') => {
    const h = history.current
    if (h.current) record(snapshot) // an edit still inside the 300 ms window counts as its own step
    const target = h[from].at(-1)
    if (!target || !restore(target)) return
    h[from] = h[from].slice(0, -1)
    if (from === 'past') h.future = [...h.future, h.current]
    else h.past = [...h.past, h.current]
    h.current = target
    sync()
  }

  return { canUndo: can.undo, canRedo: can.redo, undo: () => travel('past'), redo: () => travel('future') }
}
