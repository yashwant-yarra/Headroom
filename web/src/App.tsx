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
import { Dock, EditorBar, SheetBar, useSheet, type MenuOption } from './EditorBar'
import { inFullDetail, useKeepInView } from './canvasView'
import { tightestOf } from './load'
import { useCompact } from './useCompact'
import { Icon, IconButton, type IconName } from './icons'
import { applyChanges, bypass, edge, exportJSON, importJSON, pack, reaches, freeSpot, toGraph, toNode, unpack, updateRoutes, upright, type Design, type SysNode as SysNodeT } from './design'
import { monthlyCost, testedUsage } from './cost'
import { useSnapshotHistory } from './history'
import { challenges, isChallengeRun, markPassed, passedChallenges, type Challenge } from './challenges'
import { challengeIssue } from './challengeRules'
import { canvasImage, download, downloadText } from './canvasImage'
import { ChallengeMaker } from './ChallengeMaker'
import { designReport } from './designReport'
import { CheapestPanel } from './CheapestPanel'
import type { Layout } from './cheapest'
import { FitPanel } from './FitPanel'
import { LoadTestPanel, type Baseline } from './LoadTestPanel'
import { checkSlo, hasSlo, type Slo } from './slo'
import { Inspector } from './Inspector'
import { Readouts, type Sample } from './Readouts'
import { RequestMixPanel } from './RequestMixPanel'
import { Palette, paletteItems, type Item } from './Palette'
import { scenarios, type Scenario } from './scenarios'
import defaults from './catalog.json'
import { load, loadEngine, setDegraded, setRPS, step } from './engine'
import { api, type Catalog, type Change, type NodeParams, type Profile, type Report, type RequestType, type SimState } from './sim'
import { SYSTEM_DESIGN_PATH, challengeLink, linkedChallenge, linkedDesign, sameShare, shareHash } from './navigation'
import { unpackChallenge } from './sharedChallenge'
import { FlowEdge, GroupBox, LiveContext, SysNode } from './SysNode'

const nodeTypes = { sys: SysNode, grp: GroupBox }
const edgeTypes = { flow: FlowEdge }
const STORE = 'headroom:design'
const OLD_STORE = 'backpressure:design' // designs saved before the rename
const TICK = 0.1
const SPIKE_SECONDS = 4
const tabs = ['Component', 'Traffic', 'Load test', 'Ask AI'] as const
const tabIcons: Record<(typeof tabs)[number], IconName> = { Component: 'tune', Traffic: 'split', 'Load test': 'test', 'Ask AI': 'ask' }
const tabID = (tab: (typeof tabs)[number]) => tab.toLowerCase().replace(' ', '-')

let initial: { design: Design; shared: boolean; notice?: string; challenge?: Challenge } | null = null

const pageParams = new URLSearchParams(location.search)
const openedHash = location.hash
const shareFragment = linkedDesign(openedHash)
const challengeFragment = linkedChallenge(openedHash)
const isShared = !!(shareFragment || challengeFragment)
const savedDesignID = isShared ? null : pageParams.get('design')
const linkedExample = isShared || savedDesignID ? undefined : scenarios.find((scenario) => scenario.id === pageParams.get('example'))
const builtInChallenge = isShared || savedDesignID || linkedExample ? undefined : challenges.find((c) => c.id === pageParams.get('challenge'))
const CHAOS_DOWN_S = 8

// Built-in designs run left to right. On a phone held upright they run top to bottom instead.
function buildToFit(s: Scenario, cat: Catalog): Design {
  const d = s.build(cat)
  return matchMedia('(max-width: 900px) and (orientation: portrait)').matches ? { ...d, ...upright(d) } : d
}

// Read once per page load. Examples and share links never touch the autosaved workspace.
function initialDesign(cat: Catalog, example: Scenario | undefined) {
  if (initial) return initial
  const shared = shareFragment ? unpack(shareFragment, cat) : null
  const challenge = (challengeFragment && unpackChallenge(challengeFragment, cat)) || undefined
  const design = (example && buildToFit(example, cat)) ?? shared ?? challenge?.build(cat)
  if (design) {
    const notice = shareFragment && challenge && !shared ? 'The changes in it are damaged, so this is the challenge as it started.' :
      challengeFragment && !challenge ? 'The challenge in it is damaged, so this is only the design.' : undefined
    return initial = { design, shared: !example, notice, challenge: challenge ?? (example && builtInChallenge) }
  }
  const draft = unpack(localStorage.getItem(STORE) ?? '', cat) ?? unpack(localStorage.getItem(OLD_STORE) ?? '', cat)
  const notice = shareFragment === null && challengeFragment === null ? undefined :
    `It may be damaged or incomplete. Try copying the whole link again. This is ${draft ? 'your own draft' : 'an example'} instead.`
  return initial = { design: draft ?? buildToFit(scenarios[0], cat), shared: false, notice }
}

type ThemeProps = { theme: 'light' | 'dark'; onToggleTheme: () => void }

// insideBox: a component belongs to a group box if its center is in the box; a nested box only if it fits entirely.
function insideBox(g: SysNodeT, n: SysNodeT) {
  const w = g.width ?? g.measured?.width ?? 0
  const h = g.height ?? g.measured?.height ?? 0
  const { x, y } = n.position
  const nw = n.measured?.width ?? n.width ?? 0
  const nh = n.measured?.height ?? n.height ?? 0
  const within = (px: number, py: number) => px >= g.position.x && px <= g.position.x + w && py >= g.position.y && py <= g.position.y + h
  return n.type === 'grp' ? within(x, y) && within(x + nw, y + nh) : within(x + nw / 2, y + nh / 2)
}

const catalog = defaults as Catalog
loadEngine().catch(() => {}) // starts the download now; the editor reports a failure

export default function App(themeProps: ThemeProps) {
  return (
    <ReactFlowProvider>
      {savedDesignID ? <CloudDesign catalog={catalog} id={savedDesignID} {...themeProps} /> :
        <Editor catalog={catalog} initial={initialDesign(catalog, linkedExample ?? builtInChallenge).design} shared={initial?.shared} linkNotice={initial?.notice}
          example={linkedExample ?? builtInChallenge} initialChallenge={initial?.challenge} {...themeProps} />}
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
            <IconButton icon="reset" label="Retry" look="raised" onClick={retry} />
          </section>
        )}
        {current?.error && <p role="alert">{current.error}</p>}
        <a href="/system-design" className="btn">Open simulator</a>
        {(signInRequired || current?.error) && <DesignLibrary />}
      </section>
    </main>
  )
}

function Editor({ catalog, initial, shared, linkNotice, example, savedName, initialChallenge, theme, onToggleTheme }: {
  catalog: Catalog
  initial: Design
  shared?: boolean // opened from a share link
  linkNotice?: string // shown when the share link couldn't be opened
  example?: Scenario
  savedName?: string
  initialChallenge?: Challenge
} & ThemeProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<SysNodeT>(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial.edges)
  const [rps, setRps] = useState(initial.rps)
  const [requestTypes, setRequestTypes] = useState<RequestType[]>(initial.requestTypes ?? [])
  const [slo, setSlo] = useState<Slo>(initial.slo ?? {})
  const [challenge, setChallenge] = useState<Challenge | undefined>(initialChallenge)
  const [passed, setPassed] = useState(passedChallenges)
  const [baseline, setBaseline] = useState<Baseline | null>(null)
  const [chaos, setChaos] = useState(0) // seconds between chaos outages; 0 is off
  const [running, setRunning] = useState(true)
  const [spikeLeft, setSpikeLeft] = useState(0)
  const [preview, setPreview] = useState<{ key: string; state: SimState; history: Sample[] } | null>(null)
  const [engine, setEngine] = useState<{ ready: boolean; error?: string }>({ ready: false })
  const [simError, setSimError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [notice, setNotice] = useState(linkNotice)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [tab, setTab] = useState<(typeof tabs)[number]>('Component')
  const [report, setReport] = useState<{ r: Report; key: string; cost: number } | null>(null)
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState<string | null>(null)
  const { screenToFlowPosition, fitView, getNodesBounds } = useReactFlow()
  const counter = useRef(0)
  const testRequest = useRef(0)
  const ownLink = useRef(openedHash) // this page's link, as last read or saved
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const isolated = !!example || savedName !== undefined
  const [opened, setOpened] = useState(example) // the example on the canvas, on an example's own page
  const compact = useCompact()
  const { sheet, setSheet, tall, setTall } = useSheet()
  const canvas = useRef<HTMLElement>(null)
  const importInput = useRef<HTMLInputElement>(null)

  // The engine only cares about topology and params, not layout, so key reloads on that.
  const graph = useMemo(() => toGraph(nodes, edges, requestTypes), [nodes, edges, requestTypes])
  const graphKey = JSON.stringify(graph)
  const hasComponents = graph.nodes.length > 0
  const live = preview?.key === graphKey && !simError ? preview.state : null
  const history = preview?.key === graphKey && !simError ? preview.history : []
  const currentReport = report?.key === graphKey ? report.r : null
  // The canvas works before the engine has loaded; only the live figures wait for it.
  useEffect(() => {
    loadEngine().then(() => setEngine({ ready: true }), (e: Error) => setEngine({ ready: false, error: e.message }))
  }, [])
  useEffect(() => {
    if (engine.ready) setSimError(hasComponents ? load(JSON.parse(graphKey)) : null)
  }, [engine.ready, graphKey, hasComponents])
  useEffect(() => setHighlight(null), [graphKey])

  const runLoadTest = useCallback(async (profile: Profile, g = graph) => {
    const request = ++testRequest.current
    setTesting(true)
    setTestError(null)
    try {
      const r = await api<Report>('/api/loadtest', { graph: g, profile })
      // Priced now, as tested: later edits must not change what this result cost.
      if (request === testRequest.current) setReport({ r, key: JSON.stringify(g), cost: monthlyCost(g.nodes, testedUsage(r)) })
    } catch (e) {
      if (request === testRequest.current) setTestError((e as Error).message)
    } finally {
      if (request === testRequest.current) setTesting(false)
    }
  }, [graph])

  const effectiveRps = spikeLeft > 0 ? rps * 3 : rps
  useEffect(() => {
    if (!engine.ready || !hasComponents || !running || simError) return
    const id = setInterval(() => {
      setRPS(effectiveRps)
      const s = step(TICK)
      if (!s) return
      setPreview((p) => ({
        key: graphKey,
        state: s,
        history: [...(p?.key === graphKey ? p.history.slice(-59) : []), { latencyMs: s.latencyMs, p99Ms: s.p99Ms, errorRate: s.errorRate, throughput: s.throughput }],
      }))
      setSpikeLeft((n) => n > TICK + 1e-9 ? n - TICK : 0)
    }, TICK * 1000)
    return () => clearInterval(id)
  }, [engine.ready, hasComponents, running, effectiveRps, simError, graphKey])

  const design: Design = useMemo(() => ({ nodes, edges, rps, requestTypes, ...(hasSlo(slo) ? { slo } : {}) }), [nodes, edges, rps, requestTypes, slo])
  const snapshot = useMemo(() => pack(design), [design])
  const { canUndo, canRedo, undo, redo } = useSnapshotHistory(snapshot, nodes.some((n) => n.dragging), (target) => {
    const d = unpack(target, catalog)
    if (!d) return false
    setNodes(d.nodes)
    setEdges(d.edges)
    setRps(d.rps)
    setRequestTypes(d.requestTypes ?? [])
    setSlo(d.slo ?? {})
    return true
  })

  // Autosave so a refresh never loses work. A shared design saves into its own link,
  // so opening one never replaces the visitor's workspace.
  const autosave = useCallback((snap: string) => {
    if (isolated) return
    if (!shared) localStorage.setItem(STORE, snap)
    else if (sameShare(location.hash, ownLink.current)) { // otherwise another link is opening in this tab
      const untouched = challenge?.link && snap === pack(challenge.build(catalog))
      ownLink.current = shareHash(untouched ? null : snap, challenge?.link)
      window.history.replaceState(window.history.state, '', ownLink.current)
    }
  }, [isolated, shared, challenge, catalog])
  useEffect(() => {
    const save = () => autosave(snapshot)
    const t = setTimeout(save, 400)
    window.addEventListener('pagehide', save)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pagehide', save)
    }
  }, [snapshot, autosave])

  const flash = (msg: string) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), Math.min(7000, 1500 + msg.length * 45))
  }

  const resetPreview = () => {
    if (!engine.ready) return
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
      const box = canvas.current?.getBoundingClientRect()
      const center = screenToFlowPosition({ x: (box?.left ?? 0) + (box?.width ?? 0) / 2, y: (box?.top ?? 0) + (box?.height ?? 0) / 2 })
      const alike = nodes.filter((n) => (n.data.kind === 'group') === (it.kind === 'group')) // components may sit in a group
      const at = pos ?? freeSpot({ x: center.x - 94, y: center.y - 42 }, alike.map((n) => n.position))
      const node = toNode(id, { ...it.params, kind: it.kind }, at.x, at.y)
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }])
      setEdges((es) => es.map((e) => ({ ...e, selected: false })))
      setTab('Component')
      setSheet((open) => open && 'panel')
    },
    [nodes, screenToFlowPosition, setNodes, setEdges, setSheet],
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
    const members = nodes.filter((n) => n.id !== g.id && !n.selected && insideBox(g, n)) // selected ones already move with the drag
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
    setSlo(d.slo ?? {})
    setChallenge(undefined)
    setNotice(undefined)
    setPreview(null)
    setSpikeLeft(0)
    setHighlight(null)
    testRequest.current++
    setTesting(false)
    setTestError(null)
    setReport(null)
    if (d.nodes.length) setTimeout(() => fitView({ padding: '6%', duration: 300 }), 50) // after new nodes are measured
  }

  const clearCanvas = () => {
    if (!window.confirm('Remove all components and connections from the canvas?')) return
    const cleared = { nodes: [], edges: [], rps, requestTypes: updateRoutes(requestTypes, []), ...(hasSlo(slo) ? { slo } : {}) }
    loadDesign(cleared)
    setTab('Component')
    autosave(pack(cleared))
    flash('Canvas cleared. Press Undo to bring it back.')
  }

  // picture draws the canvas in the light theme, for paper and documents. The preview holds still meanwhile.
  const picture = async () => {
    const viewport = document.querySelector<HTMLElement>('.canvas .react-flow__viewport')
    if (!viewport) throw new Error('no canvas')
    const root = document.documentElement
    const shown = root.dataset.theme
    setRunning(false)
    root.dataset.theme = 'light'
    try {
      return await inFullDetail(() => canvasImage(viewport, getNodesBounds(nodes.map((n) => n.id))))
    } finally {
      root.dataset.theme = shown
      setRunning(running)
    }
  }

  const exportAs = async (kind: string) => {
    const title = savedName ?? challenge?.name ?? opened?.name ?? 'System design'
    if (kind === 'file') return downloadText(exportJSON(design), 'application/json', title, 'json')
    const image = await picture().catch(() => undefined)
    if (kind === 'image') return image ? download(image, title, 'png') : flash('Could not create the image.')
    const report = currentReport ?? undefined
    const html = designReport({
      title, image, design, catalog, test: report, checks: report && checks, link: shareLink(),
      date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
      usageOf: report ? testedUsage(report) : (id) => { const n = live?.nodes[id]; return n && { rps: n.in, replicas: n.replicas } },
    })
    downloadText(html, 'text/html', title, 'html')
    flash(report ? 'Report saved. Open it in a browser to read or print it.' : 'Report saved without results. Run a load test first to include them.')
  }

  const importFile = async (file: File | undefined) => {
    if (!file) return
    const d = file.size < 2e6 ? importJSON(await file.text(), catalog) : null
    if (!d) {
      flash("That file isn't a Headroom design.")
      return
    }
    loadDesign(d)
    setTab('Component')
    flash(`Imported ${file.name}`)
  }

  const shareLink = () => location.origin + location.pathname + shareHash(snapshot)

  const copyLink = async (link: string, name: string) => {
    try {
      await navigator.clipboard.writeText(link)
      flash(`${name} copied`)
    } catch {
      window.prompt(`Copy this ${name.toLowerCase()}`, link)
    }
  }

  const offered = initialChallenge?.link ? [initialChallenge, ...challenges] : challenges
  const reportCost = report?.cost ?? 0
  const checks = report && hasSlo(slo) ? checkSlo(report.r, slo, reportCost, challenge?.catchUp) : null

  const blocked = useMemo(() => challenge ? challengeIssue({ nodes, edges, requestTypes }, challenge.build(catalog), catalog, challenge.profile.outages) : null, [challenge, nodes, edges, requestTypes, catalog])

  // A challenge passes once its own load test meets its targets on the current design.
  useEffect(() => {
    if (!challenge || blocked || report?.key !== graphKey || !isChallengeRun(challenge, report.r.profile)) return
    if (checkSlo(report.r, challenge.slo, reportCost, challenge.catchUp).every((c) => c.pass) && !passedChallenges().has(challenge.id)) {
      markPassed(challenge.id)
      setPassed(passedChallenges())
      flash(`Challenge passed: ${challenge.name}`)
    }
  }, [report]) // eslint-disable-line react-hooks/exhaustive-deps

  // Chaos takes a random component down in the live preview only, never in the design, so it adds no undo steps.
  useEffect(() => {
    if (!engine.ready || !chaos || !running || simError) return
    const targets = graph.nodes.filter((n) => n.kind !== 'client')
    if (!targets.length) return
    const down = new Map<string, ReturnType<typeof setTimeout>>()
    const restore = (id: string) => {
      setDegraded(id, targets.find((n) => n.id === id)?.degraded ?? 0)
      clearTimeout(down.get(id))
      down.delete(id)
    }
    const timer = setInterval(() => {
      const n = targets[Math.floor(Math.random() * targets.length)]
      if (down.has(n.id)) return
      setDegraded(n.id, 1)
      flash(`Chaos: ${n.label ?? n.id} is down for ${CHAOS_DOWN_S} s`)
      down.set(n.id, setTimeout(() => restore(n.id), CHAOS_DOWN_S * 1000))
    }, chaos * 1000)
    return () => {
      clearInterval(timer)
      for (const id of [...down.keys()]) restore(id)
    }
  }, [engine.ready, chaos, running, simError, graphKey]) // eslint-disable-line react-hooks/exhaustive-deps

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

  const applyLayout = (next: Layout, profile: Profile) => {
    setNodes(next.nodes)
    setEdges(next.edges)
    setRequestTypes(next.requestTypes)
    setHighlight(null)
    flash('Cheapest design applied')
    void runLoadTest(profile, toGraph(next.nodes, next.edges, next.requestTypes))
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
  const duplicateSelected = () => {
    if (!selected) return
    const base = selected.id.replace(/-\d+$/, '')
    let id = base
    while (nodes.some((n) => n.id === id)) id = `${base}-${++counter.current}`
    const copy = toNode(id, { ...selected.data }, selected.position.x + 40, selected.position.y + 40)
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...copy, selected: true }])
  }

  // Shortcuts. Fields keep their own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]')) return
      const key = e.key.toLowerCase()
      if (key === 'z') (e.shiftKey ? redo : undo)()
      else if (key === 'y') redo()
      else if (key === 'd') duplicateSelected()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const selectedEdge = selected ? undefined : edges.find((e) => e.selected)
  const connect = (c: Connection | { source: string; target: string }) =>
    setEdges((es) => [...es, edge(c.source, c.target, 'sourceHandle' in c ? c.sourceHandle : null, 'targetHandle' in c ? c.targetHandle : null)])
  const targets = selected?.type === 'sys' ? nodes.filter((n) => isValidConnection(edge(selected.id, n.id))) : []
  const select = (id: string) => {
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })))
    setEdges((es) => es.map((e) => ({ ...e, selected: false })))
    openTab('Component')
  }
  // openTab shows a tab of the settings. On a phone they open under the canvas.
  const openTab = (next: (typeof tabs)[number]) => {
    setTab(next)
    setSheet('panel')
  }
  const setEdgeLatency = (ms: number) =>
    setEdges((es) => es.map((e) => e.id === selectedEdge?.id ? { ...e, data: { ...e.data, latencyMs: ms || undefined } } : e))
  // setGroupLatency writes latency onto every connection with exactly one end inside the selected group box.
  const setGroupLatency = (ms: number) => {
    if (selected?.type !== 'grp') return 0
    const inGroup = new Set(nodes.filter((n) => n.type === 'sys' && insideBox(selected, n)).map((n) => n.id))
    const crossing = new Set(edges.filter((e) => inGroup.has(e.source) !== inGroup.has(e.target)).map((e) => e.id))
    setEdges((es) => es.map((e) => crossing.has(e.id) ? { ...e, data: { ...e.data, latencyMs: ms || undefined } } : e))
    return crossing.size
  }

  const deleteSelected = () => {
    if (!selected) return
    setNodes((ns) => ns.filter((n) => n.id !== selected.id))
    cleanupTopology([selected], [])
  }

  const edgeIndex = useMemo(() => new Map(edges.map((e, i) => [e.id, i])), [edges])
  const liveCtx = useMemo(() => ({ state: live, edgeIndex, highlight }), [live, edgeIndex, highlight])
  const tightest = useMemo(() => tightestOf(graph.nodes, live), [graph, live])

  useKeepInView(compact, sheet, tall, tab === 'Component' ? selected?.id : undefined)

  const start = (s: Scenario, c?: Challenge) => {
    loadDesign(c?.link ? s.build(catalog) : buildToFit(s, catalog))
    setSheet(null)
    setOpened((was) => was && s)
    if (c) {
      setChallenge(c)
      setTab('Load test')
    } else flash(s.blurb)
  }
  const starts: MenuOption[] = [
    ...(shared ? [{ label: 'Open my draft', icon: <Icon name="edit" />, href: SYSTEM_DESIGN_PATH }] : []),
    { label: 'Examples', icon: <Icon name="examples" />, items: scenarios.map((s) => ({ label: s.name, onClick: () => start(s) })) },
    { label: 'Challenges', icon: <Icon name="trophy" />, items: offered.map((c) => ({ label: c.name, onClick: () => start(c, c), endContent: passed.has(c.id) ? 'Passed' : undefined })) },
  ]
  const empty = nodes.length === 0
  const file: MenuOption[] = [
    { label: 'Export a report', icon: <Icon name="report" />, description: 'To read or print', onClick: () => void exportAs('report'), isDisabled: empty },
    { label: 'Export an image', icon: <Icon name="image" />, description: 'PNG', onClick: () => void exportAs('image'), isDisabled: empty },
    { label: 'Export the design file', icon: <Icon name="download" />, description: 'JSON', onClick: () => void exportAs('file'), isDisabled: empty },
    { label: 'Import a design file', icon: <Icon name="upload" />, onClick: () => importInput.current?.click() },
    { type: 'divider' },
    { label: 'Clear the canvas', icon: <Icon name="trash" />, onClick: clearCanvas, isDisabled: empty, variant: 'destructive' },
  ]

  return (
    <div className="app" data-paused={!running} data-sheet={sheet} data-tall={tall}>
      <EditorBar workspace="system" theme={theme} onToggleTheme={onToggleTheme} history={{ canUndo, canRedo, undo, redo }}
        status={savedName ? { title: savedName, note: 'Save a copy to keep your edits.' } :
          opened ? { title: opened.name, note: 'Save a copy to keep your changes.' } :
            shared ? { title: 'Shared design', note: 'Your edits are kept in this page’s link.' } : undefined}
        starts={starts} file={file} onShare={() => void copyLink(shareLink(), 'Share link')}
        library={<DesignLibrary suggestedName={savedName ?? opened?.name} getSnapshot={() => snapshot} />} />
      <input ref={importInput} type="file" accept=".json,application/json" hidden aria-label="Import a design file" onChange={(e) => {
        void importFile(e.target.files?.[0])
        e.target.value = ''
      }} />

      <Palette items={items} catalog={catalog} onAdd={(it) => addNode(it)}>
        <SheetBar title="Add a component" tall={tall} setTall={setTall} onClose={() => setSheet(null)} />
      </Palette>

      <main className="canvas" ref={canvas} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <LiveContext.Provider value={liveCtx}>
          <ReactFlow<SysNodeT, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={() => openTab('Component')}
            onEdgeClick={() => openTab('Component')}
            onPaneClick={() => { if (sheet === 'add' || tab === 'Component') setSheet(null) }}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={() => (carried.current = null)}
            elevateNodesOnSelect={false}
            onDelete={({ nodes, edges }) => cleanupTopology(nodes, edges)}
            onConnect={connect}
            onReconnectStart={(_event, old) => { reconnecting.current = old.id }}
            onReconnect={(old, c) => {
              const replacement = edge(c.source, c.target, c.sourceHandle, c.targetHandle)
              if (old.id === replacement.id && old.sourceHandle === replacement.sourceHandle && old.targetHandle === replacement.targetHandle) return
              const next = edges.map((e) => e.id === old.id ? { ...e, ...replacement } : e)
              setEdges(next)
              if (old.source !== c.source || old.target !== c.target) {
                setRequestTypes(updateRoutes(requestTypes, next, (route) =>
                  [old.source === c.source && route.from === old.source && route.to === old.target ? { from: c.source, to: c.target } : route]))
              }
            }}
            onReconnectEnd={() => { reconnecting.current = undefined }}
            isValidConnection={(c) => isValidConnection(c, reconnecting.current) ?? false}
            deleteKeyCode={['Backspace', 'Delete']}
            fitView
            fitViewOptions={{ padding: '6%' }}
            minZoom={0.2}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Lines} gap={96} className="grid" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </LiveContext.Provider>
        <button type="button" className="fit-view" aria-label="Fit the design to the screen" onClick={() => void fitView({ padding: '6%', duration: 200 })}><Icon name="fit" /></button>
        {challenge && (
          <div className="challenge" role="note">
            <div>
              <strong>{challenge.link ? 'Shared challenge' : 'Challenge'}{passed.has(challenge.id) ? ' (passed)' : ''}: {challenge.name}</strong>
              <p>{challenge.blurb} Change the design, then run the load test in the Load test tab.</p>
              {blocked && <p className="challenge__issue" role="status">Can't pass yet. {blocked}</p>}
              {challenge.link && <IconButton icon="link" label="Copy challenge link" onClick={() => void copyLink(location.origin + challengeLink(challenge.link!), 'Challenge link')} />}
            </div>
            <IconButton icon="close" size={16} label="Dismiss challenge" onClick={() => setChallenge(undefined)} />
          </div>
        )}
        {notice && (
          <div className="challenge" role="alert">
            <div>
              <strong>There's a problem with this link</strong>
              <p>{notice}</p>
            </div>
            <IconButton icon="close" size={16} label="Dismiss message" onClick={() => setNotice(undefined)} />
          </div>
        )}
        {nodes.length === 0 && <p className="canvas__empty">{compact ? 'Tap Add to place your first component, or pick an example from the menu.' : 'Click a component on the left to place it, or start from Examples.'}</p>}
        {simError && <div className="canvas__error" role="alert">{simError}</div>}
        {engine.error && <div className="canvas__error" role="alert">The live preview didn't load ({engine.error}). Reload the page to try again.</div>}
        {toast && <div className="toast" role="status">{toast}</div>}
      </main>

      <aside className="panel">
        <SheetBar title={tab} tall={tall} setTall={setTall} onClose={() => setSheet(null)} />
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" id={`tab-${tabID(t)}`} aria-selected={tab === t} aria-controls={`pane-${tabID(t)}`} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="pane-component" aria-labelledby="tab-component" hidden={tab !== 'Component'}>
          <Inspector node={selected} edge={selectedEdge} live={selected ? live?.nodes[selected.id] : undefined} catalog={catalog}
            time={live?.time} labelOf={labelOf} onHighlight={setHighlight}
            links={edges.filter((e) => e.source === selected?.id)} targets={targets}
            onConnect={(target) => selected && connect({ source: selected.id, target })} onDisconnect={(e) => cleanupTopology([], [e])}
            onChange={patchSelected} onDelete={deleteSelected} onEdgeLatency={setEdgeLatency} onGroupLatency={setGroupLatency} />
        </div>
        <section role="tabpanel" id="pane-traffic" aria-labelledby="tab-traffic" hidden={tab !== 'Traffic'}>
          <RequestMixPanel types={requestTypes} edges={edges} rps={effectiveRps} live={live?.requests} labelOf={labelOf} onChange={setRequestTypes} />
        </section>
        <div role="tabpanel" id="pane-load-test" aria-labelledby="tab-load-test" hidden={tab !== 'Load test'}>
          {report && report.key !== graphKey && !testing && (
            <p className="stale">You've changed the design since this test. Run it again to see the effect.</p>
          )}
          <LoadTestPanel
            key={challenge?.id ?? 'free'}
            initialProfile={challenge?.profile}
            slo={slo}
            onSlo={setSlo}
            checks={checks}
            cost={reportCost}
            baseline={baseline}
            onPin={() => report && setBaseline({ report: report.r, cost: reportCost })}
            onUnpin={() => setBaseline(null)}
            rps={rps}
            canRun={hasComponents}
            report={report?.r ?? null}
            running={testing}
            error={testError}
            onRun={(p) => void runLoadTest(p)}
            labelOf={labelOf}
            onHighlight={setHighlight}
            components={graph.nodes.filter((n) => n.kind !== 'client').map((n) => n.id)}
          >
            {(profile) => hasComponents && !challenge && (
              <>
                <CheapestPanel layout={{ nodes, edges, requestTypes }} layoutKey={graphKey} catalog={catalog} profile={profile} slo={slo} labelOf={labelOf} onUse={applyLayout} />
                <ChallengeMaker design={design} snapshot={snapshot} catalog={catalog} profile={profile} onCopy={(link) => void copyLink(link, 'Challenge link')} />
              </>
            )}
          </LoadTestPanel>
          {hasComponents && <FitPanel graph={graph} labelOf={labelOf} onApply={applyFix}
            busiest={live ? Object.entries(live.nodes).sort((a, b) => b[1].util - a[1].util)[0]?.[0] : undefined} />}
        </div>
        <div role="tabpanel" id="pane-ask-ai" aria-labelledby="tab-ask-ai" hidden={tab !== 'Ask AI'}>
          <AiPanel graph={graph} graphKey={graphKey} rps={rps} live={live} report={currentReport} labelOf={labelOf} onHighlight={setHighlight} onApply={applyFix} shareLink={shareLink} />
        </div>
      </aside>

      <Readouts
        state={live}
        starting={!engine.ready && !engine.error}
        history={history}
        rps={rps}
        hasComponents={hasComponents}
        setRps={setRps}
        running={running}
        toggle={() => setRunning((r) => !r)}
        onReset={resetPreview}
        spiking={spikeLeft > 0}
        spike={() => setSpikeLeft(SPIKE_SECONDS)}
        cost={monthlyCost(graph.nodes, (id) => { const n = live?.nodes[id]; return n && { rps: n.in, replicas: n.replicas } })}
        slo={slo}
        chaos={chaos}
        setChaos={setChaos}
        tightest={tightest && { label: labelOf(tightest.id), util: tightest.util }}
        onTightest={() => tightest && select(tightest.id)}
      />

      <Dock items={[
        { label: 'Add', icon: 'add', open: sheet === 'add', onClick: () => setSheet(sheet === 'add' ? null : 'add') },
        ...tabs.map((t) => {
          const open = sheet === 'panel' && tab === t
          return { label: t, icon: tabIcons[t], open, onClick: () => open ? setSheet(null) : openTab(t) }
        }),
      ]} />
    </div>
  )
}

