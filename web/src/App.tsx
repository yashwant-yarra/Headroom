import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import { AiPanel } from './AiPanel'
import { applyChanges, bypass, edge, pack, reaches, toGraph, unpack, type Design, type SysNode as SysNodeT } from './design'
import { LoadTestPanel } from './LoadTestPanel'
import { Inspector } from './Inspector'
import { Readouts, type Sample } from './Readouts'
import { makeNode, scenarios } from './scenarios'
import { api, load, loadEngine, setRPS, step, type Change, type Kind, type NodeParams, type Profile, type Report, type SimState } from './sim'
import { FlowEdge, Glyph, LiveContext, SysNode } from './SysNode'

const nodeTypes = { sys: SysNode }
const edgeTypes = { flow: FlowEdge }
// Palette order follows a request's path: edge, routing, compute, data, outside.
const kinds: Kind[] = ['client', 'cdn', 'gateway', 'loadbalancer', 'ratelimiter', 'server', 'cache', 'queue', 'database', 'search', 'storage', 'external']
const STORE = 'headroom:design'
const OLD_STORE = 'backpressure:design' // designs saved before the rename
const TICK = 0.1
const SPIKE_SECONDS = 4
const tabs = ['Component', 'Load test', 'Ask AI'] as const

type Catalog = Record<Kind, NodeParams>

let initial: Design | null = null

// initialDesign reads once per page load: share link, then autosave, then the first example.
function initialDesign(cat: Catalog): Design {
  if (initial) return initial
  const fromHash = new URLSearchParams(location.hash.slice(1)).get('d')
  // Drop the link once read so a refresh shows your latest edits, not the original share.
  if (fromHash) history.replaceState(null, '', location.pathname)
  initial = (fromHash && unpack(fromHash)) || unpack(localStorage.getItem(STORE) ?? localStorage.getItem(OLD_STORE) ?? '') || scenarios[0].build(cat)
  return initial
}

type ThemeProps = { theme: 'light' | 'dark'; onToggleTheme: () => void }

export default function App(themeProps: ThemeProps) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    loadEngine().then(setCatalog, (e: Error) => setFailed(e.message))
  }, [])
  if (failed) return <div className="boot">The simulation engine didn't load: {failed} Reload the page to try again.</div>
  if (!catalog) return <div className="boot">Loading the simulation engine…</div>
  return (
    <ReactFlowProvider>
      <Editor catalog={catalog} initial={initialDesign(catalog)} {...themeProps} />
    </ReactFlowProvider>
  )
}

function Editor({ catalog, initial, theme, onToggleTheme }: { catalog: Catalog; initial: Design } & ThemeProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<SysNodeT>(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial.edges)
  const [rps, setRps] = useState(initial.rps)
  const [running, setRunning] = useState(true)
  const [spikeLeft, setSpikeLeft] = useState(0)
  const [live, setLive] = useState<SimState | null>(null)
  const [history, setHistory] = useState<Sample[]>([])
  const [simError, setSimError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [tab, setTab] = useState<(typeof tabs)[number]>('Component')
  const [report, setReport] = useState<{ r: Report; key: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState<string | null>(null)
  const { screenToFlowPosition, fitView } = useReactFlow()
  const counter = useRef(0)

  // The engine only cares about topology and params, not layout, so key reloads on that.
  const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges])
  const graphKey = JSON.stringify(graph)
  useEffect(() => {
    setSimError(load(JSON.parse(graphKey)))
  }, [graphKey])

  const runLoadTest = useCallback(async (profile: Profile, g = graph) => {
    setTesting(true)
    setTestError(null)
    try {
      const r = await api<Report>('/api/loadtest', { graph: g, profile })
      setReport({ r, key: JSON.stringify(g) })
    } catch (e) {
      setTestError((e as Error).message)
    } finally {
      setTesting(false)
    }
  }, [graph])

  const effectiveRps = spikeLeft > 0 ? rps * 3 : rps
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => {
      setRPS(effectiveRps)
      const s = step(TICK)
      if (!s) return
      setLive(s)
      setHistory((h) => [...h.slice(-59), { latencyMs: s.latencyMs, errorRate: s.errorRate, throughput: s.throughput }])
      setSpikeLeft((n) => Math.max(0, n - TICK))
    }, TICK * 1000)
    return () => clearInterval(id)
  }, [running, effectiveRps])

  // Autosave so a refresh never loses work.
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(STORE, pack({ nodes, edges, rps })), 400)
    return () => clearTimeout(t)
  }, [nodes, edges, rps])

  const flash = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), Math.min(7000, 1500 + msg.length * 45)) // long enough to read
  }

  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      const target = nodes.find((n) => n.id === c.target)
      return (
        c.source !== c.target &&
        target?.data.kind !== 'client' &&
        !edges.some((e) => e.source === c.source && e.target === c.target) &&
        !reaches(edges, c.target, c.source) // would create a loop
      )
    },
    [nodes, edges],
  )

  const addNode = useCallback(
    (kind: Kind, pos?: { x: number; y: number }) => {
      let id: string = kind
      while (nodes.some((n) => n.id === id)) id = `${kind}-${++counter.current}`
      const at = pos ?? screenToFlowPosition({ x: window.innerWidth / 2 - 80, y: window.innerHeight / 2 - 40 })
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...makeNode(catalog, kind, id, at.x, at.y), selected: true }])
    },
    [nodes, catalog, screenToFlowPosition, setNodes],
  )

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    const kind = e.dataTransfer.getData('application/x-kind') as Kind
    if (kinds.includes(kind)) addNode(kind, screenToFlowPosition({ x: e.clientX - 80, y: e.clientY - 30 }))
  }

  const loadDesign = (d: Design) => {
    setNodes(d.nodes)
    setEdges(d.edges)
    setRps(d.rps)
    setHistory([])
    setHighlight(null)
    setReport(null)
    setTimeout(() => fitView({ padding: '8%', duration: 300 }), 50) // after new nodes are measured
  }

  const shareLink = () => `${location.origin}${location.pathname}#d=${pack({ nodes, edges, rps })}`

  const share = async () => {
    await navigator.clipboard.writeText(shareLink())
    flash('Share link copied')
  }

  const labelOf = (id: string) => nodes.find((n) => n.id === id)?.data.label ?? id

  const applyFix = (changes: Change[]) => {
    const next = applyChanges(nodes, edges, changes, catalog)
    setNodes(next.nodes)
    setEdges(next.edges)
    setHighlight(null)
    flash(next.skipped ? `Applied, but skipped ${next.skipped} change${next.skipped > 1 ? 's' : ''} that didn't fit this design` : 'Fix applied')
    if (report) {
      setTab('Load test')
      void runLoadTest(report.r.profile, toGraph(next.nodes, next.edges))
    }
  }

  const selected = nodes.find((n) => n.selected)
  const patchSelected = (patch: Partial<NodeParams>) =>
    setNodes((ns) => ns.map((n) => (n.id === selected?.id ? { ...n, data: { ...n.data, ...patch } } : n)))
  const deleteSelected = () => {
    if (!selected) return
    setNodes((ns) => ns.filter((n) => n.id !== selected.id))
    setEdges(bypass(edges, selected.id))
  }

  const edgeIndex = useMemo(() => new Map(edges.map((e, i) => [e.id, i])), [edges])
  const liveCtx = useMemo(() => ({ state: live, edgeIndex, highlight }), [live, edgeIndex, highlight])

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="wordmark">Headroom</h1>
        <p className="tagline">Draw a system, turn up the traffic, see where it gives.</p>
        <div className="topbar__actions">
          <button className="btn" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`} onClick={onToggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <label className="scenario">
            <span className="visually-hidden">Start from an example</span>
            <select
              value=""
              onChange={(e) => {
                const s = scenarios[Number(e.target.value)]
                if (s) {
                  loadDesign(s.build(catalog))
                  flash(s.blurb)
                }
              }}
            >
              <option value="" disabled>Start from an example…</option>
              {scenarios.map((s, i) => (
                <option key={s.name} value={i}>{s.name}</option>
              ))}
            </select>
          </label>
          <button className="btn" onClick={share}>Copy share link</button>
        </div>
      </header>

      <nav className="palette" aria-label="Components">
        {kinds.map((k) => (
          <button
            key={k}
            className="palette__item"
            draggable
            onDragStart={(e) => e.dataTransfer.setData('application/x-kind', k)}
            onClick={() => addNode(k)}
            title={`Add ${catalog[k].label}`}
          >
            <Glyph kind={k} size={22} />
            <span>{catalog[k].label}</span>
          </button>
        ))}
      </nav>

      <main className="canvas" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <LiveContext.Provider value={liveCtx}>
          <ReactFlow<SysNodeT, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={() => setTab('Component')}
            onNodesDelete={(deleted) => setEdges(deleted.reduce((es, n) => bypass(es, n.id), edges))}
            onConnect={(c) => setEdges((es) => [...es, edge(c.source, c.target)])}
            isValidConnection={isValidConnection}
            deleteKeyCode={['Backspace', 'Delete']}
            fitView
            fitViewOptions={{ padding: '8%' }}
            minZoom={0.2}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Lines} gap={24} className="grid" />
            <Background variant={BackgroundVariant.Lines} gap={120} id="major" className="grid grid--major" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </LiveContext.Provider>
        {simError && <div className="canvas__error" role="alert">{simError}</div>}
        {toast && <div className="toast" role="status">{toast}</div>}
      </main>

      <aside className="panel">
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`pane-${t}`} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="pane-Component" aria-labelledby="tab-Component" hidden={tab !== 'Component'}>
          <Inspector node={selected} live={selected ? live?.nodes[selected.id] : undefined} onChange={patchSelected} onDelete={deleteSelected} />
        </div>
        <div role="tabpanel" id="pane-Load test" aria-labelledby="tab-Load test" hidden={tab !== 'Load test'}>
          {report && report.key !== graphKey && !testing && (
            <p className="stale">You've changed the design since this test. Run it again to see the effect.</p>
          )}
          <LoadTestPanel
            rps={rps}
            report={report?.r ?? null}
            running={testing}
            error={testError}
            onRun={(p) => void runLoadTest(p)}
            labelOf={labelOf}
            onHighlight={setHighlight}
          />
        </div>
        <div role="tabpanel" id="pane-Ask AI" aria-labelledby="tab-Ask AI" hidden={tab !== 'Ask AI'}>
          <AiPanel graph={graph} rps={rps} live={live} report={report?.r ?? null} labelOf={labelOf} onHighlight={setHighlight} onApply={applyFix} shareLink={shareLink} />
        </div>
      </aside>

      <Readouts
        state={live}
        history={history}
        rps={rps}
        setRps={setRps}
        running={running}
        toggle={() => setRunning((r) => !r)}
        spiking={spikeLeft > 0}
        spike={() => setSpikeLeft(SPIKE_SECONDS)}
      />
    </div>
  )
}

