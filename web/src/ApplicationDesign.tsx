import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider,
  getViewportForBounds, useEdgesState, useNodesState, useReactFlow, type NodeProps, type XYPosition,
} from '@xyflow/react'
import { toPng } from 'html-to-image'
import '@xyflow/react/dist/base.css'
import { accountError, accountsUnconfigured, useAccountSession } from './accounts'
import { componentGroups, isStepKind, stepAccent, stepComponent, type StepKind } from './applicationComponents'
import {
  checkoutFlow, flowSnapshot, newStep, readDraft, readFlow, saveDraft,
  type ApplicationFlow, type FlowStep, type Transition,
} from './applicationFlow'
import { checkFlow, flowMarkdown, tidyLayout } from './applicationTools'
import { DesignLibrary } from './DesignLibrary'
import { useSnapshotHistory } from './history'
import { APPLICATION_DESIGN_PATH, SYSTEM_DESIGN_PATH } from './navigation'
import './applicationDesign.css'

type ThemeProps = { theme: 'light' | 'dark'; onToggleTheme: () => void }

const params = new URLSearchParams(location.search)
const designId = params.get('design')
const checkoutURL = `${APPLICATION_DESIGN_PATH}?example=checkout`
const showCheckout = params.get('example') === 'checkout'
const COMPONENT_DRAG_TYPE = 'application/x-headroom-flow-component'

export default function ApplicationDesign(props: ThemeProps) {
  return (
    <ReactFlowProvider>
      {designId ? <SavedApplication id={designId} {...props} /> :
        <FlowEditor initial={showCheckout ? checkoutFlow : undefined} isExample={showCheckout} {...props} />}
    </ReactFlowProvider>
  )
}

function SavedApplication({ id, ...props }: ThemeProps & { id: string }) {
  const { session, retry } = useAccountSession()
  const service = session.status === 'ready' ? session.service : null
  const uid = session.status === 'ready' ? session.account?.uid : undefined
  const [result, setResult] = useState<{ uid: string; flow?: ApplicationFlow; error?: string } | null>(null)

  useEffect(() => {
    if (!uid || !service) return
    let active = true
    service.getDesign(uid, id).then((design) => {
      if (!active) return
      const flow = design && readFlow(design.snapshot)
      setResult(flow ? { uid, flow } : { uid, error: 'This application design is unavailable in your library.' })
    }).catch((error: unknown) => {
      if (active) setResult({ uid, error: accountError(error, 'Could not open this design.') })
    })
    return () => { active = false }
  }, [id, service, uid])

  const current = uid && result?.uid === uid ? result : null
  if (current?.flow) return <FlowEditor key={uid} initial={current.flow} {...props} />
  const signedOut = session.status === 'ready' && !uid
  const message = current?.error ?? (session.status === 'unconfigured' ? accountsUnconfigured :
    session.status === 'failed' ? session.message :
      signedOut ? 'Sign in through My designs to open this private design.' : 'Opening your saved design…')

  return (
    <main className="boot">
      <div className="flow-boot">
        <h1 className="wordmark">Application Design</h1>
        <p role="status">{message}</p>
        <div className="flow-row">
          <a className="btn" href={APPLICATION_DESIGN_PATH}>Open workspace</a>
          {(signedOut || current?.error) && <DesignLibrary />}
          {session.status === 'failed' && <button className="btn" onClick={retry}>Retry</button>}
        </div>
      </div>
    </main>
  )
}

function AppStep({ data, selected }: NodeProps<FlowStep>) {
  return (
    <section className="sys application-node" data-kind={data.kind} data-group={stepComponent(data.kind)?.group} data-selected={selected}
      style={{ '--accent': stepAccent(data.kind) } as CSSProperties}>
      <Handle id="left" type="target" position={Position.Left} aria-label="Left input" />
      <Handle id="top" type="target" position={Position.Top} aria-label="Top input" />
      <div className="sys__head">
        <StepIcon kind={data.kind} size={18} />
        <span className="sys__label">{data.title || 'Untitled step'}</span>
      </div>
      <p className="application-node__kind">{data.kind}</p>
      {data.route && <code className="application-node__route">{data.route}</code>}
      <Handle id="right" type="source" position={Position.Right} aria-label="Right output" />
      <Handle id="bottom" type="source" position={Position.Bottom} aria-label="Bottom output" />
    </section>
  )
}

// StepIcon matches System Design's Glyph: same stroke, colored by the step's group.
function StepIcon({ kind, size = 16 }: { kind: StepKind; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ color: stepAccent(kind) }} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={stepComponent(kind)?.icon} />
    </svg>
  )
}

const nodeTypes = { appStep: AppStep }
const edgeDefaults = { type: 'smoothstep' as const, markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--line-dim)' } }

function FlowEditor({ initial, isExample, theme, onToggleTheme }: ThemeProps & { initial?: ApplicationFlow; isExample?: boolean }) {
  const [startingFlow] = useState(() => initial ?? readDraft())
  const [title, setTitle] = useState(startingFlow.title)
  const [nodes, setNodes, onNodesChange] = useNodesState(startingFlow.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(startingFlow.edges)
  const [entryId, setEntryId] = useState(startingFlow.entryId)
  const [trail, setTrail] = useState<string[]>([])
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const { fitView, getNodesBounds, getZoom, screenToFlowPosition, setCenter } = useReactFlow<FlowStep, Transition>()

  const entry = nodes.find((node) => node.id === entryId) ?? nodes[0]
  const step = nodes.find((node) => node.selected)
  const referenceField = step && stepComponent(step.data.kind)?.reference
  const transition = edges.find((edge) => edge.selected)
  const active = nodes.find((node) => node.id === trail.at(-1))
  const nextSteps = active ? edges.filter((edge) => edge.source === active.id) : []
  const issues = checkFlow({ nodes, edges, entryId })
  const flagged = new Set(issues.map((issue) => issue.stepId))

  const { canUndo, canRedo, undo, redo } = useSnapshotHistory(
    flowSnapshot({ title, nodes, edges, entryId }),
    nodes.some((node) => node.dragging),
    (target) => {
      const flow = readFlow(target)
      if (!flow) return false
      setTitle(flow.title)
      setNodes(flow.nodes)
      setEdges(flow.edges)
      setEntryId(flow.entryId)
      setNotice('')
      return true
    },
  )

  useEffect(() => {
    if (initial || nodes.some((node) => node.dragging)) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      try {
        saveDraft({ title, nodes, edges, entryId })
        setStorageError('')
      } catch {
        setStorageError('Browser autosave is unavailable.')
      }
    })
    return () => { active = false }
  }, [initial, title, nodes, edges, entryId])

  const centerOn = (node: FlowStep) => {
    void setCenter(node.position.x + 88, node.position.y + 42, { zoom: getZoom(), duration: 180 })
  }

  const addStep = (kind: StepKind, position?: XYPosition) => {
    const anchor = step ?? nodes.at(-1)
    const x = position?.x ?? anchor?.position.x ?? 0
    let y = position?.y ?? (anchor ? anchor.position.y + 125 : 0)
    if (!position) {
      while (nodes.some((node) => Math.abs(node.position.x - x) < 180 && Math.abs(node.position.y - y) < 125)) y += 125
    }
    const node = newStep(crypto.randomUUID(), kind, kind, x, y)
    setNodes((current) => [...current.map((item) => ({ ...item, selected: false })), { ...node, selected: true }])
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })))
    if (!position) centerOn(node)
  }

  const updateStep = (values: Partial<FlowStep['data']>) => {
    setNodes((current) => current.map((node) => node.id === step?.id ? { ...node, data: { ...node.data, ...values } } : node))
  }

  const duplicateStep = (source: FlowStep) => {
    const { kind, title: name, route, notes } = source.data
    const node = newStep(crypto.randomUUID(), kind, `${name} copy`.slice(0, 80), source.position.x + 40, source.position.y + 40, route, notes)
    setNodes((current) => [...current.map((item) => ({ ...item, selected: false })), { ...node, selected: true }])
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })))
  }

  const selectStep = (id: string) => {
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === id })))
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })))
    const node = nodes.find((item) => item.id === id)
    if (node) centerOn(node)
  }

  const tidy = () => {
    setNodes(tidyLayout({ nodes, edges, entryId }))
    requestAnimationFrame(() => void fitView({ padding: 0.24, duration: 200 }))
  }

  const download = (href: string, extension: string) => {
    const link = document.createElement('a')
    link.href = href
    link.download = `${(title.trim() || 'application').replace(/[^\w-]+/g, '-').toLowerCase()}.${extension}`
    link.click()
  }

  const exportSpec = () => {
    const markdown = flowMarkdown({ title, nodes, edges, entryId }, (node) => stepComponent(node.data.kind)?.reference?.label)
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }))
    download(url, 'md')
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const exportImage = async () => {
    const viewport = document.querySelector<HTMLElement>('.app--flow .react-flow__viewport')
    if (!viewport || !nodes.length) return
    const bounds = getNodesBounds(nodes.map((node) => node.id)) // ids: use React Flow's measured sizes, not our copy
    const width = Math.ceil(bounds.width + 80)
    const height = Math.ceil(bounds.height + 80)
    const { x, y, zoom } = getViewportForBounds(bounds, width, height, 1, 1, '40px')
    // html-to-image drops the stylesheet colors of SVG children (edges, labels, arrowheads), so pin them inline while it runs.
    const svgParts = [...viewport.querySelectorAll<SVGElement>('svg *')].map((el) => {
      const { stroke, fill } = getComputedStyle(el)
      const saved = el.getAttribute('style')
      el.style.stroke = stroke
      el.style.fill = fill
      return () => saved === null ? el.removeAttribute('style') : el.setAttribute('style', saved)
    })
    try {
      const options = {
        backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--blueprint').trim(),
        width, height, pixelRatio: 2,
        style: { width: `${width}px`, height: `${height}px`, transform: `translate(${x}px, ${y}px) scale(${zoom})` },
      }
      await toPng(viewport, options) // Chrome's first html-to-image render can come back blank before fonts are embedded
      download(await toPng(viewport, options), 'png')
      setNotice('')
    } catch {
      setNotice('Could not create the image.')
    } finally {
      svgParts.forEach((restore) => restore())
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || active) return
      if ((event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]')) return // fields keep their own undo
      const key = event.key.toLowerCase()
      if (key === 'z') (event.shiftKey ? redo : undo)()
      else if (key === 'y') redo()
      else if (key === 'd' && step) duplicateStep(step)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const clearCanvas = () => {
    if (!window.confirm('Remove all steps and transitions from the canvas?')) return
    setNodes([])
    setEdges([])
    setEntryId(undefined)
    setTrail([])
    setNotice('Canvas cleared. Press Undo to bring it back.')
  }

  const removeStep = (id: string) => {
    setNodes((current) => current.filter((node) => node.id !== id))
    setEdges((current) => current.filter((edge) => edge.source !== id && edge.target !== id))
  }

  const connect = (
    { source, target, sourceHandle, targetHandle }: Pick<Transition, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>,
    label = 'Continue',
  ) => {
    if (source === target) return
    const id = crypto.randomUUID()
    setEdges((current) => current.some((edge) => edge.source === source && edge.target === target) ? current :
      [...current, { id, source, target, sourceHandle, targetHandle, label }])
  }

  // A step pair holds at most one transition, so an edit that would duplicate one is refused.
  const pairTaken = (id: string, source: string, target: string) =>
    source === target || edges.some((edge) => edge.id !== id && edge.source === source && edge.target === target)

  const updateTransition = (id: string, values: Partial<Pick<Transition, 'source' | 'target' | 'sourceHandle' | 'targetHandle' | 'label'>>) => {
    setEdges((current) => current.map((edge) => edge.id === id ? { ...edge, ...values } : edge))
  }

  const selectTransition = (id: string) => {
    setNodes((current) => current.map((node) => ({ ...node, selected: false })))
    setEdges((current) => current.map((edge) => ({ ...edge, selected: edge.id === id })))
  }

  const stepName = (id: string) => nodes.find((node) => node.id === id)?.data.title || 'Untitled step'

  const preview = (id: string, previous: string[]) => {
    const node = nodes.find((item) => item.id === id)
    if (node) {
      setTrail([...previous, id])
      centerOn(node)
    }
  }

  const statusText = notice || storageError || (initial
    ? `${isExample ? 'Checkout example' : 'Saved copy'} · use My designs to save your changes`
    : 'Autosaved in this browser')

  return (
    <div className="app app--flow">
      <header className="topbar">
        <h1 className="wordmark"><a className="wordmark__home" href="/" aria-label="Headroom home">Headroom</a></h1>
        <p className="tagline">Application Design</p>
        <div className="topbar__actions">
          <button className="btn" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`} onClick={onToggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <a className="btn" href={SYSTEM_DESIGN_PATH}>System Design</a>
          {initial ? <a className="btn" href={APPLICATION_DESIGN_PATH}>Open my draft</a> : <a className="btn" href={checkoutURL}>Checkout example</a>}
          <button type="button" className="btn" onClick={clearCanvas} disabled={nodes.length === 0}>Clear all</button>
          <button className="btn" disabled={!nodes.length} onClick={exportSpec}>Download spec</button>
          <button className="btn" disabled={!nodes.length} onClick={() => void exportImage()}>Download image</button>
          <DesignLibrary suggestedName={title || 'Untitled application'}
            getSnapshot={() => flowSnapshot({ title, nodes, edges, entryId: entry?.id })} />
        </div>
      </header>

      <ComponentPalette title={title} onTitle={setTitle} disabled={!!active} onAdd={addStep} />

      <main className="canvas" aria-label="Application flow canvas"
        onDragOver={(event) => {
          if (active || !event.dataTransfer.types.includes(COMPONENT_DRAG_TYPE)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(event) => {
          if (active || !event.dataTransfer.types.includes(COMPONENT_DRAG_TYPE)) return
          event.preventDefault()
          const kind = event.dataTransfer.getData(COMPONENT_DRAG_TYPE)
          if (isStepKind(kind)) addStep(kind, screenToFlowPosition({ x: event.clientX, y: event.clientY }))
        }}>
        <div className="flow-toolbar">
          <p className="flow-toolbar__count">
            {nodes.length} {nodes.length === 1 ? 'step' : 'steps'} · {edges.length} {edges.length === 1 ? 'transition' : 'transitions'}
            {issues.length > 0 && <span className="flow-toolbar__issues"> · {issues.length} {issues.length === 1 ? 'issue' : 'issues'}</span>}
          </p>
          <div className="flow-toolbar__actions">
            {!active && <>
              <button className="btn" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>Undo</button>
              <button className="btn" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>Redo</button>
              <button className="btn" title="Arrange steps by their path from the start" disabled={nodes.length < 2} onClick={tidy}>Tidy</button>
            </>}
            <button className={active ? 'btn' : 'btn btn--primary'} disabled={!entry}
              onClick={() => active ? setTrail([]) : entry && preview(entry.id, [])}>
              {active ? 'Exit walkthrough' : 'Start walkthrough'}
            </button>
          </div>
        </div>
        <ReactFlow nodes={nodes.map((node) => ({
          ...node,
          className: [
            node.id === active?.id ? 'application-step--active' : node.id === entry?.id ? 'application-step--entry' : '',
            !active && flagged.has(node.id) ? 'application-step--issue' : '',
          ].join(' ').trim() || undefined,
          ariaLabel: `${node.data.kind}: ${node.data.title || 'Untitled step'}${node.id === entry?.id ? ' (starting step)' : ''}`,
        }))}
          edges={edges.map((edge) => ({
            ...edge,
            sourceHandle: edge.sourceHandle ?? 'right',
            targetHandle: edge.targetHandle ?? 'left',
          }))}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
          onNodesDelete={(deleted) => {
            if (deleted.some((node) => node.id === entryId)) setEntryId(undefined)
          }}
          onConnect={(connection) => connect(connection)} nodeTypes={nodeTypes} defaultEdgeOptions={edgeDefaults}
          nodesDraggable={!active} nodesConnectable={!active} elementsSelectable={!active}
          edgesReconnectable={!active} onReconnect={(old, { source, target, sourceHandle, targetHandle }) => {
            if (!pairTaken(old.id, source, target)) updateTransition(old.id, { source, target, sourceHandle, targetHandle })
          }} deleteKeyCode={active ? null : ['Delete', 'Backspace']}
          isValidConnection={({ source, target }) => source !== target} minZoom={0.3} fitView fitViewOptions={{ padding: 0.24 }} proOptions={{ hideAttribution: true }}>
          <Background variant={BackgroundVariant.Lines} gap={24} className="grid" />
          <Background variant={BackgroundVariant.Lines} gap={120} id="major" className="grid grid--major" />
          <Controls showInteractive={false} />
        </ReactFlow>
        {!nodes.length && <p className="canvas__empty">Add a component from the palette to start, or open the checkout example.</p>}
      </main>

      <aside className="panel" aria-label={active ? 'Walkthrough' : 'Properties'}>
        {active ? (
          <div className="inspector">
            <h2 className="panel__title">Walkthrough</h2>
            <div className="flow-walk" aria-live="polite">
              <p className="field__hint">{active.data.kind}</p>
              <h3 className="flow-walk__title">{active.data.title || 'Untitled step'}</h3>
              {active.data.route && <p>{stepComponent(active.data.kind)?.reference?.label ?? 'Reference'} <code>{active.data.route}</code></p>}
              {active.data.notes && <p>{active.data.notes}</p>}
            </div>
            {nextSteps.length
              ? nextSteps.map((edge) => (
                <button key={edge.id} className="btn btn--primary" onClick={() => preview(edge.target, trail)}>{edge.label || 'Continue'}</button>
              ))
              : <p className="field__hint">End of this path.</p>}
            <div className="flow-row">
              <button className="btn" disabled={trail.length < 2} onClick={() => preview(trail[trail.length - 2], trail.slice(0, -2))}>Back</button>
              <button className="btn" onClick={() => entry && preview(entry.id, [])}>Restart</button>
            </div>
          </div>
        ) : step ? (
          <div className="inspector">
            <label className="field">
              <span className="field__label"><StepIcon kind={step.data.kind} /> Component type</span>
              <select value={step.data.kind} onChange={(event) => {
                const kind = event.target.value
                if (isStepKind(kind)) updateStep({ kind, title: step.data.title === step.data.kind ? kind : step.data.title })
              }}>
                {componentGroups.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.components.map(({ kind }) => <option key={kind}>{kind}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">Step name</span>
              <input value={step.data.title} maxLength={80} onChange={(event) => updateStep({ title: event.target.value })} />
            </label>
            {(referenceField || step.data.route) && <label className="field">
              <span className="field__label">{referenceField?.label ?? 'Reference'}</span>
              <input value={step.data.route} maxLength={160} placeholder={referenceField?.placeholder}
                onChange={(event) => updateStep({ route: event.target.value })} />
            </label>}
            <label className="field">
              <span className="field__label">Notes</span>
              <textarea value={step.data.notes} maxLength={1000} rows={3}
                onChange={(event) => updateStep({ notes: event.target.value })} />
            </label>
            <button className="btn" disabled={entry?.id === step.id} onClick={() => setEntryId(step.id)}>
              {entry?.id === step.id ? 'Starting step' : 'Set as starting step'}
            </button>
            {edges.some((edge) => edge.source === step.id) && (
              <div className="field">
                <span className="field__label">Transitions</span>
                {edges.filter((edge) => edge.source === step.id).map((edge) => (
                  <button key={edge.id} className="btn flow-link" onClick={() => selectTransition(edge.id)}>
                    {edge.label || 'Continue'} → {stepName(edge.target)}
                  </button>
                ))}
              </div>
            )}
            <TransitionForm key={step.id} targets={nodes.filter((node) =>
              node.id !== step.id && !edges.some((edge) => edge.source === step.id && edge.target === node.id))}
              onConnect={(target, label) => connect({ source: step.id, target }, label)} />
            <button className="btn" title="Duplicate (Ctrl+D)" onClick={() => duplicateStep(step)}>Duplicate step</button>
            <button className="btn btn--quiet" onClick={() => {
              if (step.id === entryId) setEntryId(undefined)
              removeStep(step.id)
            }}>Remove step {step.data.title}</button>
          </div>
        ) : transition ? (
          <div className="inspector">
            <h2 className="panel__title">Transition</h2>
            <label className="field">
              <span className="field__label">Action label</span>
              <input value={transition.label} maxLength={80} onChange={(event) => updateTransition(transition.id, { label: event.target.value })} />
            </label>
            {(['source', 'target'] as const).map((end) => (
              <label key={end} className="field">
                <span className="field__label">{end === 'source' ? 'From' : 'To'}</span>
                <select value={transition[end]} onChange={(event) => updateTransition(transition.id, { [end]: event.target.value })}>
                  {nodes.map((node) => (
                    <option key={node.id} value={node.id} disabled={node.id !== transition[end] && (end === 'source'
                      ? pairTaken(transition.id, node.id, transition.target)
                      : pairTaken(transition.id, transition.source, node.id))}>
                      {node.data.title || 'Untitled step'}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <p className="field__hint">You can also drag either end of the connection onto another step.</p>
            <button className="btn btn--quiet" onClick={() => setEdges((current) => current.filter((edge) => edge.id !== transition.id))}>Remove transition</button>
          </div>
        ) : (
          <div className="panel__empty">
            <p>Select a step or transition to edit it.</p>
            <p>Drag from a right or bottom output to a left or top input to connect steps. Press Delete to remove what's selected.</p>
            {nodes.length > 0 && <h2 className="panel__title">Flow checks</h2>}
            {nodes.length > 0 && !issues.length && <p>No problems found.</p>}
            {issues.map((issue) => issue.stepId
              ? <button key={issue.stepId + issue.message} type="button" className="flow-issue" onClick={() => selectStep(issue.stepId!)}>{issue.message}</button>
              : <p key={issue.message} className="flow-issue">{issue.message}</p>)}
          </div>
        )}
      </aside>

      <footer className="readouts"><p className="field__hint" role="status">{statusText}</p></footer>
    </div>
  )
}

function ComponentPalette({ title, onTitle, disabled, onAdd }: {
  title: string
  onTitle: (title: string) => void
  disabled: boolean
  onAdd: (kind: StepKind) => void
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const groups = componentGroups.map(({ label, components }) =>
    ({ label, components: components.filter(({ kind }) => `${label} ${kind}`.toLowerCase().includes(query)) }))

  return (
    <nav className="palette" aria-label="Application components">
      <label className="palette__search">
        <span className="visually-hidden">Application name</span>
        <input value={title} maxLength={80} placeholder="Application name" onChange={(event) => onTitle(event.target.value)} />
      </label>
      <label className="palette__search">
        <span className="visually-hidden">Search components</span>
        <input type="search" placeholder="Search components" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      {groups.map(({ label, components }, i) => components.length > 0 && (
        // key on query so groups reopen to their default when the search is cleared
        <details key={label + (query ? ':q' : '')} className="palette__group" open={!!query || i === 0}>
          <summary>{label} <span className="palette__count">{components.length}</span></summary>
          {components.map(({ kind }) => (
            <button key={kind} type="button" className="palette__item" title={`Add ${kind.toLowerCase()}`}
              disabled={disabled} draggable={!disabled}
              onDragStart={(event) => {
                event.dataTransfer.setData(COMPONENT_DRAG_TYPE, kind)
                event.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => onAdd(kind)}>
              <StepIcon kind={kind} size={18} />
              <span>{kind}</span>
            </button>
          ))}
        </details>
      ))}
      {groups.every(({ components }) => !components.length) && <p className="palette__empty">No components match “{search}”.</p>}
    </nav>
  )
}

function TransitionForm({ targets, onConnect }: {
  targets: FlowStep[]
  onConnect: (target: string, label: string) => void
}) {
  const [target, setTarget] = useState('')
  const [label, setLabel] = useState('')
  const validTarget = targets.some((node) => node.id === target)
  if (!targets.length) return null

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!validTarget) return
    onConnect(target, label.trim() || 'Continue')
    setTarget('')
    setLabel('')
  }

  return (
    <form className="inspector flow-form" onSubmit={submit}>
      <label className="field">
        <span className="field__label">Add transition to</span>
        <select value={validTarget ? target : ''} required onChange={(event) => setTarget(event.target.value)}>
          <option value="">Choose a step</option>
          {targets.map((node) => <option key={node.id} value={node.id}>{node.data.title || 'Untitled step'}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field__label">Action label</span>
        <input value={label} maxLength={80} placeholder="Continue" onChange={(event) => setLabel(event.target.value)} />
      </label>
      <button className="btn" type="submit" disabled={!validTarget}>Connect steps</button>
    </form>
  )
}
