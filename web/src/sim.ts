// Types mirror engine/*.go JSON tags; the Go engine is the single source of truth.
export type Kind =
  | 'client' | 'loadbalancer' | 'server' | 'cache' | 'database' | 'queue'
  | 'cdn' | 'gateway' | 'ratelimiter' | 'search' | 'storage' | 'external'

export type NodeParams = {
  kind: Kind
  label?: string
  rps?: number
  capacity?: number
  replicas?: number
  latencyMs?: number
  hitRate?: number
  maxBacklog?: number
}
export type GraphNode = NodeParams & { id: string }
export type Graph = { nodes: GraphNode[]; edges: { from: string; to: string }[] }

export type NodeState = { in: number; out: number; util: number; backlog: number; dropped: number; latencyMs: number }
export type SimState = {
  t: number
  clientRps: number
  throughput: number
  errorRate: number
  latencyMs: number
  nodes: Record<string, NodeState>
  edgeFlow: number[]
}

declare global {
  interface Window {
    Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }
    simCatalog(): string
    simLoad(graph: string): string | { error: string }
    simSetRPS(rps: number): void
    simStep(dt: number): string
  }
}

let ready: Promise<Record<Kind, NodeParams>> | null = null

// loadEngine fetches wasm_exec.js + engine.wasm once and resolves with the node catalog.
export function loadEngine() {
  ready ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = '/wasm_exec.js'
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Could not load the simulation engine script.'))
    document.head.appendChild(s)
  }).then(async () => {
    const go = new window.Go()
    const { instance } = await WebAssembly.instantiateStreaming(fetch('/engine.wasm', { cache: 'no-cache' }), go.importObject) // revalidate so a deploy never pairs new UI with an old engine
    void go.run(instance)
    return JSON.parse(window.simCatalog())
  })
  return ready
}

export function load(g: Graph): string | null {
  const r = window.simLoad(JSON.stringify(g))
  return typeof r === 'string' ? null : r.error
}

export const setRPS = (rps: number) => window.simSetRPS(rps)

export function step(dt: number): SimState | null {
  const s = window.simStep(dt)
  return s ? JSON.parse(s) : null
}

export type Profile = { type: 'ramp' | 'spike' | 'soak'; startRps: number; peakRps: number; durationS: number }
export type Report = {
  profile: Profile
  series: { t: number; rps: number; throughput: number; errorRate: number; latencyMs: number }[]
  peakUtil: Record<string, number>
  firstSaturated?: string
  saturatedAtRps?: number
  breakingRps?: number
  maxErrorRate: number
  peakLatencyMs: number
  finalLatencyMs: number
  finalThroughput: number
}
export type Change = { op: 'set_param' | 'insert_between'; nodeId: string; field: string; value: number; kind: string; label: string; from: string; to: string }
export type Advice = { summary: string; bottleneckNodeId: string; fixes: { title: string; why: string; changes: Change[] }[] }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  } catch {
    throw new ApiError(0, "Couldn't reach the server. Check your connection and try again.")
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? `The server answered ${res.status}.`)
  return data as T
}
