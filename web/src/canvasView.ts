import { useEffect, useSyncExternalStore } from 'react'
import { useReactFlow, useViewportStore } from '@xyflow/react'
import type { Sheet } from './EditorBar'

// Below this zoom a component's small print can't be read, so it shows only its name and load, larger.
const FAR = 0.72
export function useFar() {
  const zoomedOut = useViewportStore((s) => s.transform[2] < FAR)
  return useSyncExternalStore(watchDetail, () => fullDetail) ? false : zoomedOut
}

// inFullDetail shows every component's small print while it draws, so a picture has it at any zoom.
let fullDetail = false
const watchers = new Set<() => void>()
const watchDetail = (watcher: () => void) => {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}
export async function inFullDetail<T>(draw: () => Promise<T>): Promise<T> {
  const set = (on: boolean) => {
    fullDetail = on
    watchers.forEach((watcher) => watcher())
  }
  set(true)
  try {
    await new Promise((resolve) => setTimeout(resolve, 200)) // until it has redrawn, and any change of theme has faded in
    return await draw()
  } finally {
    set(false)
  }
}

// useKeepInView moves the canvas when the sheet opens or closes, because that changes its height:
// to the node being edited if there is one, and otherwise to the whole design.
export function useKeepInView(compact: boolean, sheet: Sheet, tall: boolean, focusID: string | undefined) {
  const { fitView, getNode, getZoom, setCenter } = useReactFlow()
  useEffect(() => {
    if (!compact) return
    const timer = setTimeout(() => {
      const node = sheet === 'panel' && focusID ? getNode(focusID) : undefined
      if (!node) return void fitView({ padding: '6%', duration: 200 })
      const { width = 188, height = 84 } = node.measured ?? {}
      void setCenter(node.position.x + width / 2, node.position.y + height / 2, { zoom: Math.max(getZoom(), 0.5), duration: 200 })
    }, 30) // once the canvas has its new size
    return () => clearTimeout(timer)
  }, [compact, sheet, tall, focusID, fitView, getNode, getZoom, setCenter])
}
