// Types mirror engine/*.go JSON tags; the Go engine is the single source of truth.
export type EngineKind =
  | 'client' | 'loadbalancer' | 'server' | 'cache' | 'database' | 'queue'
  | 'cdn' | 'gateway' | 'ratelimiter' | 'search' | 'storage' | 'external' | 'pubsub'
// A group is a labeled box on the canvas (VPC, region, ...). It never reaches the engine.
export type Kind = EngineKind | 'group'
export type Catalog = Record<EngineKind, NodeParams>

export type NodeParams = {
  kind: Kind
  label?: string
  rps?: number
  capacity?: number
  replicas?: number
  latencyMs?: number
  hitRate?: number
  maxBacklog?: number
  degraded?: number // share of capacity lost; 1 = down
  timeoutMs?: number
  retries?: number
  maxReplicas?: number
  targetUtil?: number
  scaleDelayS?: number
  breakerThreshold?: number
  breakerCooldownS?: number
  warmupS?: number
  readReplicas?: number
  shards?: number // database: parts the data is split into, each with its own replicas
  hotShare?: number // database: share of requests that go to the busiest shard
  maxConcurrent?: number // server: requests one replica holds at once
  service?: string // cloud service this stands for, e.g. "aws.sqs"
  pricePerMonth?: number // USD per replica, instead of the list price
  pricePerMillion?: number // USD per million requests, instead of the list price
  width?: number // group boxes only
  height?: number
}
export type GraphNode = NodeParams & { id: string }
export type Route = { from: string; to: string }
export type GraphEdge = Route & { latencyMs?: number }
export type RequestType = {
  id: string
  label: string
  weight: number
  writes?: boolean
  routes?: Route[]
  queueableShare?: number
  queueRoutes?: Route[]
}
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[]; requestTypes?: RequestType[] }

export type NodeState = { in: number; out: number; util: number; backlog: number; dropped: number; latencyMs: number; replicas: number; retried?: number
  inProgress?: number; limitRps?: number; atLimit?: boolean; breakerOpen?: boolean; hitRate?: number; degraded?: number; othersUtil?: number }
export type RequestMetrics = { rps: number; throughput: number; errorRate: number; latencyMs: number; p95Ms: number; p99Ms: number }
export type RequestStats = RequestMetrics & { synchronous?: RequestMetrics; queueable?: RequestMetrics }
// Where the average response time goes. The parts add up to it.
export type TimeSpent = { nodes: Record<string, { workMs: number; waitMs?: number }>; networkMs?: number }
export type SimState = {
  t: number
  clientRps: number
  throughput: number
  errorRate: number
  latencyMs: number
  p95Ms: number
  p99Ms: number
  nodes: Record<string, NodeState>
  edgeFlow: number[]
  requests?: Record<string, RequestStats>
  time?: TimeSpent
}

declare global {
  interface Window {
    Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }
    simCatalog(): string
    simLoad(graph: string): string | { error: string }
    simSetRPS(rps: number): void
    simSetDegraded(id: string, share: number): void
    simStep(dt: number): string
  }
}

let ready: Promise<Catalog> | null = null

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
export const setDegraded = (id: string, share: number) => window.simSetDegraded(id, share)

export function step(dt: number): SimState | null {
  const s = window.simStep(dt)
  return s ? JSON.parse(s) : null
}

// The component is down unless lost (share of capacity) or slower (times longer per request) says it only struggles.
export type Outage = { node: string; atS: number; forS: number; lost?: number; slower?: number }
export type Profile = {
  type: 'ramp' | 'spike' | 'soak' | 'day' | 'custom'
  startRps: number
  peakRps: number
  durationS: number
  outages?: Outage[]
  points?: [number, number][] // custom traffic: seconds and req/s
}
export type RequestSummary = {
  peakRps: number
  maxErrorRate: number
  peakLatencyMs: number
  peakP99Ms: number
  finalThroughput: number
}
export type RequestReport = RequestSummary & {
  id: string
  label: string
  share: number
  queueableShare?: number
  synchronous?: RequestSummary
  queueable?: RequestSummary
}
export type Report = {
  profile: Profile
  series: { t: number; rps: number; throughput: number; errorRate: number; latencyMs: number; p99Ms: number }[]
  peakUtil: Record<string, number>
  firstSaturated?: string
  saturatedAtRps?: number
  breakingRps?: number
  breakingAtS?: number
  maxErrorRate: number
  peakLatencyMs: number
  peakP99Ms: number
  slowest?: TimeSpent & { atS: number; rps: number; latencyMs: number } // when responses took longest
  peakReplicas?: Record<string, number>
  meanReplicas?: Record<string, number>
  meanIn?: Record<string, number>
  atLimit?: string[] // servers that held as many requests at once as they can
  lostQueued?: number // share of queued work that failed later, after users had their answer
  leftInQueues?: number // requests still waiting at the end
  finalLatencyMs: number
  finalThroughput: number
  requestTypes?: RequestReport[]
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
  if (!res.ok) throw new ApiError(res.status, data.error ?? (res.status === 504 ? 'That took too long. Try again.' : `The server answered ${res.status}.`))
  return data as T
}
