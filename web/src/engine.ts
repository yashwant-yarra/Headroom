import type { Graph, SimState } from './sim'
import engineURL from './wasm/engine.wasm?url'
import supportURL from './wasm/wasm_exec.js?url'

// The Go engine that runs the live preview. Everything but loadEngine needs it loaded.

declare global {
  interface Window {
    Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }
    simLoad(graph: string): string | { error: string }
    simSetRPS(rps: number): void
    simSetDegraded(id: string, share: number): void
    simStep(dt: number): string
  }
}

let loading: Promise<void> | undefined

export function loadEngine() {
  loading ??= Promise.all([WebAssembly.compileStreaming(fetch(engineURL)), addScript(supportURL)]).then(async ([module]) => {
    const go = new window.Go()
    void go.run(await WebAssembly.instantiate(module, go.importObject))
  })
  return loading
}

function addScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('its script could not be fetched'))
    document.head.appendChild(script)
  })
}

export function load(g: Graph): string | null {
  const r = window.simLoad(JSON.stringify(g))
  return typeof r === 'string' ? null : r.error
}

export const setRPS = (rps: number) => window.simSetRPS(rps)
export const setDegraded = (id: string, share: number) => window.simSetDegraded(id, share)

export function step(dt: number): SimState | null {
  const s = window.simStep(dt)
  return s ? JSON.parse(s) : null
}
