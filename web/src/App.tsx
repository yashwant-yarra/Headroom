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
import { accountError, accountsUnconfigured, useAccountSession } from './accounts'
import { AiPanel } from './AiPanel'
import { DesignLibrary } from './DesignLibrary'
import { applyChanges, bypass, edge, pack, reaches, toGraph, toNode, unpack, updateRoutes, type Design, type SysNode as SysNodeT } from './design'
import { LoadTestPanel } from './LoadTestPanel'
import { Inspector } from './Inspector'
import { Readouts, type Sample } from './Readouts'
import { RequestMixPanel } from './RequestMixPanel'
import { Palette, paletteItems, type Item } from './Palette'
import { scenarios, type Scenario } from './scenarios'
import { api, load, loadEngine, setRPS, step, type Catalog, type Change, type NodeParams, type Profile, type Report, type RequestType, type SimState } from './sim'
import { FlowEdge, GroupBox, LiveContext, SysNode } from './SysNode'

const nodeTypes = { sys: SysNode, grp: GroupBox }
const edgeTypes = { flow: FlowEdge }
const STORE = 'headroom:design'
const OLD_STORE = 'backpressure:design' // designs saved before the rename
const TICK = 0.1
const SPIKE_SECONDS = 4
const tabs = ['Component', 'Traffic', 'Load test', 'Ask AI'] as const
const tabID = (tab: (typeof tabs)[number]) => tab.toLowerCase().replace(' ', '-')

let initial: Design | null = null

const pageParams = new URLSearchParams(location.search)
const shareFragment = new URLSearchParams(location.hash.slice(1)).get('d')
const savedDesignID = shareFragment ? null : pageParams.get('design')
const linkedExample = shareFragment || savedDesignID ? undefined : scenarios.find((scenario) => scenario.id === pageParams.get('example'))

// Read once per page load. Direct example links open a fresh, unsaved canvas.
function initialDesign(cat: Catalog, example: Scenario | undefined): Design {
  if (initial) return initial
  if (example) {
    initial = example.build(cat)
    return initial
  }
  // Drop the link once read so a refresh shows your latest edits, not the original share.
  const shared = shareFragment && unpack(shareFragment, cat)
  const saved = unpack(localStorage.getItem(STORE) ?? '', cat) ?? unpack(localStorage.getItem(OLD_STORE) ?? '', cat)
  initial = shared || saved || scenarios[0].build(cat)
  if (shared) {
    localStorage.setItem(STORE, pack(shared))
    const url = new URL(location.href)
    url.hash = ''
    url.searchParams.delete('example')
    url.searchParams.delete('design')
    history.replaceState(null, '', url.pathname + url.search)
  }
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
      {savedDesignID ? <CloudDesign catalog={catalog} id={savedDesignID} {...themeProps} /> :
        <Editor catalog={catalog} initial={initialDesign(catalog, linkedExample)} example={linkedExample} {...themeProps} />}
    </ReactFlowProvider>
  )
}

function CloudDesign({ catalog, id, ...themeProps }: { catalog: Catalog; id: string } & ThemeProps) {
  const { session, retry } = useAccountSession()
  const [result, setResult] = useState<{ uid: string; saved?: { name: string; design: Design }; error?: string } | null>(null)
  const service = session.status === 'ready' ? session.service : null
  const uid = session.status === 'ready' ? session.account?.uid : undefined
  useEffect(() => {
    if (!service || !uid) return
    let active = true
    service.getDesign(uid, id).then((saved) => {
      if (!active) return
      const design = saved && unpack(saved.snapshot, catalog)
      setResult(saved && design ? { uid, saved: { name: saved.name, design } } :
        { uid, error: 'This design is unavailable in your library.' })
    }).catch((error: unknown) => {
      if (active) setResult({ uid, error: accountError(error, 'Could not open this saved design.') })
    })
    return () => { active = false }
  }, [service, uid, id, catalog])

  const current = uid && result?.uid === uid ? result : null
  if (current?.saved) return <Editor key={uid} catalog={catalog} initial={current.saved.design} savedName={current.saved.name} {...themeProps} />

  const signInRequired = session.status === 'ready' && !session.account
  const unavailable = session.status === 'unconfigured' || session.status === 'failed'
  const loading = !signInRequired && !unavailable && !current?.error
  return (
    <main className="boot">
      <section className="cloud-design-gate">
        <h1>Saved design</h1>
        {loading && <p role="status">Opening your saved design…</p>}
        {signInRequired && <p>Sign in through My designs to open this private design.</p>}
        {session.status === 'unconfigured' && <p>{accountsUnconfigured}</p>}
        {session.status === 'failed' && (
          <section>
            <p role="alert">{session.message}</p>
            <button type="button" className="btn" onClick={retry}>Retry</button>
          </section>
        )}
        {current?.error && <p role="alert">{current.error}</p>}
        <a href="/system-design" className="btn">Open simulator</a>
        {(signInRequired || current?.error) && <DesignLibrary />}
      </section>
    </main>
  )
}

function Editor({ catalog, initial, example, savedName, theme, onToggleTheme }: {
  catalog: Catalog
  initial: Design
  example?: Scenario
  savedName?: string
} & ThemeProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<SysNodeT>(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial.edges)
  const [rps, setRps] = useState(initial.rps)
  const [requestTypes, setRequestTypes] = useState<RequestType[]>(initial.requestTypes ?? [])
  const [running, setRunning] = useState(true)
  const [spikeLeft, setSpikeLeft] = useState(0)
  const [preview, setPreview] = useState<{ key: string; state: SimState; history: Sample[] } | null>(null)
  const [simError, setSimError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [tab, setTab] = useState<(typeof tabs)[number]>('Component')
  const [report, setReport] = useState<{ r: Report; key: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState<string | null>(null)
  const { screenToFlowPosition, fitView } = useReactFlow()
  const counter = useRef(0)
  const testRequest = useRef(0)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const isolated = !!example || savedName !== undefined

  // The engine only cares about topology and params, not layout, so key reloads on that.
  const graph = useMemo(() => toGraph(nodes, edges, requestTypes), [nodes, edges, requestTypes])
  const graphKey = JSON.stringify(graph)
  const hasComponents = graph.nodes.length > 0
  const live = preview?.key === graphKey && !simError ? preview.state : null
  const history = preview?.key === graphKey && !simError ? preview.history : []
  const currentReport = report?.key === graphKey ? report.r : null
  useEffect(() => {
    setSimError(hasComponents ? load(JSON.parse(graphKey)) : null)
    setHighlight(null)
  }, [graphKey, hasComponents])

  const runLoadTest = useCallback(async (profile: Profile, g = graph) => {
    const request = ++testRequest.current
    setTesting(true)
    setTestError(null)
    try {
      const r = await api<Report>('/api/loadtest', { graph: g, profile })
      if (request === testRequest.current) setReport({ r, key: JSON.stringify(g) })
    } catch (e) {
      if (request === testRequest.current) setTestError((e as Error).message)
    } finally {
      if (request === testRequest.current) setTesting(false)
    }
  }, [graph])

  const effectiveRps = spikeLeft > 0 ? rps * 3 : rps
  useEffect(() => {
    if (!hasComponents || !running || simError) return
    const id = setInterval(() => {
      setRPS(effectiveRps)
      const s = step(TICK)
      if (!s) return
      setPreview((p) => ({
        key: graphKey,
        state: s,
        history: [...(p?.key === graphKey ? p.history.slice(-59) : []), { latencyMs: s.latencyMs, errorRate: s.errorRate, throughput: s.throughput }],
      }))
      setSpikeLeft((n) => n > TICK + 1e-9 ? n - TICK : 0)
    }, TICK * 1000)
    return () => clearInterval(id)
  }, [hasComponents, running, effectiveRps, simError, graphKey])

  // Autosave so a refresh never loses work.
  useEffect(() => {
    if (isolated) return
    const save = () => localStorage.setItem(STORE, pack({ nodes, edges, rps, requestTypes }))
    const t = setTimeout(save, 400)
    window.addEventListener('pagehide', save)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pagehide', save)
    }
  }, [nodes, edges, rps, requestTypes, isolated])

  const flash = (msg: string) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), Math.min(7000, 1500 + msg.length * 45))
  }

  const resetPreview = () => {
    const error = load(graph)
    setSimError(error)
    setPreview(null)
    setSpikeLeft(0)
    if (!error) flash('Live simulation reset')
  }

  const isValidConnection = useCallback(
    (c: Connection | Edge, replacedId?: string) => {
      const source = nodes.find((n) => n.id === c.source)
      const target = nodes.find((n) => n.id === c.target)
      const otherEdges = replacedId ? edges.filter((e) => e.id !== replacedId) : edges
      return (
        source && target &&
        source.data.kind !== 'group' &&
        c.source !== c.target &&
        target.data.kind !== 'client' && target.data.kind !== 'group' &&
        otherEdges.length < 300 &&
        !otherEdges.some((e) => e.source === c.source && e.target === c.target) &&
        !reaches(otherEdges, c.target, c.source) // would create a loop
      )
    },
    [nodes, edges],
  )

  const items = useMemo(() => paletteItems(catalog), [catalog])
  const itemByKey = useMemo(() => new Map(items.map((it) => [it.key, it])), [items])

  const addNode = useCallback(
    (it: Item, pos?: { x: number; y: number }) => {
      let id = it.idBase
      while (nodes.some((n) => n.id === id)) id = `${it.idBase}-${++counter.current}`
      const at = pos ?? screenToFlowPosition({ x: window.innerWidth / 2 - 80, y: window.innerHeight / 2 - 40 })
      const node = toNode(id, { ...it.params, kind: it.kind }, at.x, at.y)
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }])
      setTab('Component')
    },
    [nodes, screenToFlowPosition, setNodes],
  )

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    const it = itemByKey.get(e.dataTransfer.getData('application/x-item'))
    if (it) addNode(it, screenToFlowPosition({ x: e.clientX - 80, y: e.clientY - 30 }))
  }

  // Dragging a group box carries the components inside it along.
  const carried = useRef<{ start: { x: number; y: number }; members: Map<string, { x: number; y: number }> } | null>(null)
  const reconnecting = useRef<string | undefined>(undefined)
  const onNodeDragStart = (_e: unknown, g: SysNodeT) => {
    carried.current = null
    if (g.type !== 'grp') return
    const w = g.width ?? g.measured?.width ?? 0
    const h = g.height ?? g.measured?.height ?? 0
    // A component comes along if its center is in the box; a nested box only if it fits entirely.
    const inside = (n: SysNodeT) => {
      const { x, y } = n.position
      const nw = n.measured?.width ?? n.width ?? 0
      const nh = n.measured?.height ?? n.height ?? 0
      const within = (px: number, py: number) => px >= g.position.x && px <= g.position.x + w && py >= g.position.y && py <= g.position.y + h
      return n.type === 'grp' ? within(x, y) && within(x + nw, y + nh) : within(x + nw / 2, y + nh / 2)
    }
    const members = nodes.filter((n) => n.id !== g.id && !n.selected && inside(n)) // selected ones already move with the drag
    carried.current = { start: g.position, members: new Map(members.map((n) => [n.id, n.position])) }
  }
  const onNodeDrag = (_e: unknown, g: SysNodeT) => {
    const c = carried.current
    if (!c?.members.size) return
    const dx = g.position.x - c.start.x
    const dy = g.position.y - c.start.y
    setNodes((ns) => ns.map((n) => {
      const p = c.members.get(n.id)
      return p ? { ...n, position: { x: p.x + dx, y: p.y + dy } } : n
    }))
  }

  const loadDesign = (d: Design) => {
    setNodes(d.nodes)
    setEdges(d.edges)
    setRps(d.rps)
    setRequestTypes(d.requestTypes ?? [])
    setPreview(null)
    setSpikeLeft(0)
    setHighlight(null)
    testRequest.current++
    setTesting(false)
    setTestError(null)
    setReport(null)
    if (d.nodes.length) setTimeout(() => fitView({ padding: '8%', duration: 300 }), 50) // after new nodes are measured
  }

  const clearCanvas = () => {
    if (!window.confirm('Remove all components and connections from the canvas?')) return
    const cleared = { nodes: [], edges: [], rps, requestTypes: updateRoutes(requestTypes, []) }
    loadDesign(cleared)
    setTab('Component')
    if (!isolated) localStorage.setItem(STORE, pack(cleared))
    flash('Canvas cleared')
  }

  const shareLink = () => `${location.origin}${location.pathname}#d=${encodeURIComponent(pack({ nodes, edges, rps, requestTypes }))}`

  const share = async () => {
    try {
      await navigator.clipboard.writeText(shareLink())
      flash('Share link copied')
    } catch {
      window.prompt('Copy this share link', shareLink())
    }
  }

  const labelOf = (id: string) => nodes.find((n) => n.id === id)?.data.label ?? id

  const applyFix = (changes: Change[]) => {
    const next = applyChanges(nodes, edges, changes, catalog, requestTypes)
    if (next.skipped === changes.length) {
      flash('No changes fit this design')
      return false
    }
    setNodes(next.nodes)
    setEdges(next.edges)
    setRequestTypes(next.requestTypes)
    setHighlight(null)
    flash(next.skipped ? `Fix applied. Skipped ${next.skipped} invalid change${next.skipped === 1 ? '' : 's'}.` : 'Fix applied')
    if (currentReport) {
      setTab('Load test')
      void runLoadTest(currentReport.profile, toGraph(next.nodes, next.edges, next.requestTypes))
    }
    return true
  }

  const selected = nodes.find((n) => n.selected)
  const patchSelected = (patch: Partial<NodeParams>) =>
    setNodes((ns) => ns.map((n) => (n.id === selected?.id ? { ...n, data: { ...n.data, ...patch } } : n)))
  const cleanupTopology = (deletedNodes: SysNodeT[], deletedEdges: Edge[]) => {
    const nodeIDs = new Set(deletedNodes.map((n) => n.id))
    const edgeIDs = new Set(deletedEdges.map((e) => e.id))
    const remaining = edges.filter((e) => !edgeIDs.has(e.id) || nodeIDs.has(e.source) || nodeIDs.has(e.target))
    const next = deletedNodes.reduce((d, n) => bypass(d.edges, n.id, d.requestTypes),
      { edges: remaining, requestTypes: updateRoutes(requestTypes, remaining) })
    setEdges(next.edges)
    setRequestTypes(next.requestTypes)
  }
  const deleteSelected = () => {
    if (!selected) return
    setNodes((ns) => ns.filter((n) => n.id !== selected.id))
    cleanupTopology([selected], [])
  }

  const edgeIndex = useMemo(() => new Map(edges.map((e, i) => [e.id, i])), [edges])
  const liveCtx = useMemo(() => ({ state: live, edgeIndex, highlight }), [live, edgeIndex, highlight])

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="wordmark"><a className="wordmark__home" href="/" aria-label="Headroom home">Headroom</a></h1>
        <p className="tagline">{savedName ? `${savedName} · Save a copy to keep edits.` :
          example ? 'Save a copy or share a link to keep changes to this example.' : 'Draw a system, turn up the traffic, see where it gives.'}</p>
        <div className="topbar__actions">
          <button className="btn" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`} onClick={onToggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <label className="scenario">
            <span className="visually-hidden">Start from an example</span>
            <select
              value=""
              onChange={(e) => {
                const s = scenarios.find((scenario) => scenario.id === e.target.value)
                if (s) {
                  loadDesign(s.build(catalog))
                  flash(s.blurb)
                }
              }}
            >
              <option value="" disabled>Start from an example…</option>
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" onClick={clearCanvas} disabled={nodes.length === 0}>Clear all</button>
          <button className="btn" onClick={share}>Copy share link</button>
          <DesignLibrary suggestedName={savedName ?? example?.name} getSnapshot={() => pack({ nodes, edges, rps, requestTypes })} />
        </div>
      </header>

      <Palette items={items} catalog={catalog} onAdd={(it) => addNode(it)} />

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
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={() => (carried.current = null)}
            elevateNodesOnSelect={false}
            onDelete={({ nodes, edges }) => cleanupTopology(nodes, edges)}
            onConnect={(c) => setEdges((es) => [...es, edge(c.source, c.target)])}
            onReconnectStart={(_event, old) => { reconnecting.current = old.id }}
            onReconnect={(old, c) => {
              if (old.source !== c.source || old.target !== c.target) {
                const next = edges.map((e) => e.id === old.id ? edge(c.source, c.target) : e)
                setEdges(next)
                setRequestTypes(updateRoutes(requestTypes, next, (route) =>
                  [old.source === c.source && route.from === old.source && route.to === old.target ? { from: c.source, to: c.target } : route]))
              }
            }}
            onReconnectEnd={() => { reconnecting.current = undefined }}
            isValidConnection={(c) => isValidConnection(c, reconnecting.current) ?? false}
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
        {nodes.length === 0 && <p className="canvas__empty">Add a component from the palette to start.</p>}
        {simError && <div className="canvas__error" role="alert">{simError}</div>}
        {toast && <div className="toast" role="status">{toast}</div>}
      </main>

      <aside className="panel">
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" id={`tab-${tabID(t)}`} aria-selected={tab === t} aria-controls={`pane-${tabID(t)}`} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="pane-component" aria-labelledby="tab-component" hidden={tab !== 'Component'}>
          <Inspector node={selected} live={selected ? live?.nodes[selected.id] : undefined} catalog={catalog} onChange={patchSelected} onDelete={deleteSelected} />
        </div>
        <section role="tabpanel" id="pane-traffic" aria-labelledby="tab-traffic" hidden={tab !== 'Traffic'}>
          <RequestMixPanel types={requestTypes} edges={edges} rps={effectiveRps} live={live?.requests} labelOf={labelOf} onChange={setRequestTypes} />
        </section>
        <div role="tabpanel" id="pane-load-test" aria-labelledby="tab-load-test" hidden={tab !== 'Load test'}>
          {report && report.key !== graphKey && !testing && (
            <p className="stale">You've changed the design since this test. Run it again to see the effect.</p>
          )}
          <LoadTestPanel
            rps={rps}
            canRun={hasComponents}
            report={report?.r ?? null}
            running={testing}
            error={testError}
            onRun={(p) => void runLoadTest(p)}
            labelOf={labelOf}
            onHighlight={setHighlight}
          />
        </div>
        <div role="tabpanel" id="pane-ask-ai" aria-labelledby="tab-ask-ai" hidden={tab !== 'Ask AI'}>
          <AiPanel graph={graph} graphKey={graphKey} rps={rps} live={live} report={currentReport} labelOf={labelOf} onHighlight={setHighlight} onApply={applyFix} shareLink={shareLink} />
        </div>
      </aside>

      <Readouts
        state={live}
        history={history}
        rps={rps}
        hasComponents={hasComponents}
        setRps={setRps}
        running={running}
        toggle={() => setRunning((r) => !r)}
        onReset={resetPreview}
        spiking={spikeLeft > 0}
        spike={() => setSpikeLeft(SPIKE_SECONDS)}
      />
    </div>
  )
}

