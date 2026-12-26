import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider,
  useEdgesState, useNodesState, useReactFlow, type NodeProps, type XYPosition,
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import { accountError, accountsUnconfigured, useAccountSession } from './accounts'
import { componentGroups, isStepKind, stepAccent, stepComponent, type StepKind } from './applicationComponents'
import {
  checkoutFlow, flowSnapshot, newStep, readDraft, readFlow, saveDraft,
  type ApplicationFlow, type FlowStep, type Transition,
} from './applicationFlow'
import { checkFlow, flowMarkdown, tidyLayout } from './applicationTools'
import { canvasImage, download, downloadText } from './canvasImage'
import { DesignLibrary } from './DesignLibrary'
import { Dock, EditorBar, SheetBar, useSheet, type MenuOption } from './EditorBar'
import { inFullDetail, useFar, useKeepInView } from './canvasView'
import { useCompact } from './useCompact'
import { useSnapshotHistory } from './history'
import { Icon, IconButton } from './icons'
import { APPLICATION_DESIGN_PATH } from './navigation'
import { Plate } from './Plate'
import './applicationDesign.css'

type ThemeProps = { theme: 'light' | 'dark'; onToggleTheme: () => void }

const params = new URLSearchParams(location.search)
const designId = params.get('design')
const checkoutURL = `${APPLICATION_DESIGN_PATH}?example=checkout`
const showCheckout = params.get('example') === 'checkout'
// The example runs left to right, or top to bottom on a phone held upright.
const narrow = matchMedia('(max-width: 900px) and (orientation: portrait)').matches
const exampleFlow = { ...checkoutFlow, ...tidyLayout(checkoutFlow, narrow) }
const COMPONENT_DRAG_TYPE = 'application/x-headroom-flow-component'

export default function ApplicationDesign(props: ThemeProps) {
  return (
    <ReactFlowProvider>
      {designId ? <SavedApplication id={designId} {...props} /> :
        <FlowEditor initial={showCheckout ? exampleFlow : undefined} {...props} />}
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
          {session.status === 'failed' && <IconButton look="raised" icon="reset" label="Retry" onClick={retry} />}
        </div>
      </div>
    </main>
  )
}

function AppStep({ data, selected }: NodeProps<FlowStep>) {
  const far = useFar()
  return (
    <section className={`step${far ? ' step--far' : ''}`} data-kind={data.kind} data-selected={selected}
      style={{ '--accent': stepAccent(data.kind) } as CSSProperties}>
      <Handle id="left" type="target" position={Position.Left} aria-label="Left input" />
      <Handle id="top" type="target" position={Position.Top} aria-label="Top input" />
      <StepIcon kind={data.kind} />
      <div className="step__text">
        <span className="step__title">{data.title || 'Untitled step'}</span>
        {data.kind !== data.title && <span className="step__kind">{data.kind}</span>}
        {data.route && <span className="step__route">{data.route}</span>}
      </div>
      <Handle id="right" type="source" position={Position.Right} aria-label="Right output" />
      <Handle id="bottom" type="source" position={Position.Bottom} aria-label="Bottom output" />
    </section>
  )
}

const StepIcon = ({ kind, size }: { kind: StepKind; size?: number }) => <Plate path={stepComponent(kind)?.icon} color={stepAccent(kind)} size={size} />

const nodeTypes = { appStep: AppStep }
const edgeDefaults = { type: 'smoothstep' as const, markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--road)', width: 9, height: 9 } }

function FlowEditor({ initial, theme, onToggleTheme }: ThemeProps & { initial?: ApplicationFlow }) {
  const [startingFlow] = useState(() => initial ?? readDraft())
  const [title, setTitle] = useState(startingFlow.title)
  const [nodes, setNodes, onNodesChange] = useNodesState(startingFlow.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(startingFlow.edges)
  const [entryId, setEntryId] = useState(startingFlow.entryId)
  const [trail, setTrail] = useState<string[]>([])
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const compact = useCompact()
  const { sheet, setSheet, tall, setTall } = useSheet()
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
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

  // On a phone the canvas follows what is being edited or walked through instead.
  useKeepInView(compact, sheet, tall, active?.id ?? step?.id)
  const centerOn = (node: FlowStep) => {
    if (!compact) void setCenter(node.position.x + 94, node.position.y + 42, { zoom: getZoom(), duration: 180 })
  }

  const flash = (message: string) => {
    setNotice(message)
    clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(''), 5000)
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
    setSheet((open) => open && 'panel')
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

  const fit = () => void fitView({ padding: '6%', duration: 200 })
  const tidy = () => {
    const laid = tidyLayout({ nodes, edges, entryId }, narrow)
    setNodes(laid.nodes)
    setEdges(laid.edges)
    setTimeout(fit, 50)
  }

  const exportSpec = () => {
    const markdown = flowMarkdown({ title, nodes, edges, entryId }, (node) => stepComponent(node.data.kind)?.reference?.label)
    downloadText(markdown, 'text/markdown', title || 'application', 'md')
  }

  const exportImage = async () => {
    const viewport = document.querySelector<HTMLElement>('.app--flow .react-flow__viewport')
    if (!viewport || !nodes.length) return
    try {
      const bounds = getNodesBounds(nodes.map((node) => node.id)) // ids: use React Flow's measured sizes, not our copy
      download(await inFullDetail(() => canvasImage(viewport, bounds)), title || 'application', 'png')
    } catch {
      flash('Could not create the image.')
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
    flash('Canvas cleared. Press Undo to bring it back.')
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
      setSheet('panel')
      centerOn(node)
    }
  }

  const starts: MenuOption[] = [
    initial ? { label: 'Open my draft', icon: <Icon name="edit" />, href: APPLICATION_DESIGN_PATH } : { label: 'Checkout example', icon: <Icon name="examples" />, href: checkoutURL },
  ]
  const file: MenuOption[] = [
    { label: 'Export the spec', icon: <Icon name="report" />, description: 'Markdown', onClick: exportSpec, isDisabled: !nodes.length },
    { label: 'Export an image', icon: <Icon name="image" />, description: 'PNG', onClick: () => void exportImage(), isDisabled: !nodes.length },
    { type: 'divider' },
    { label: 'Clear the canvas', icon: <Icon name="trash" />, onClick: clearCanvas, isDisabled: !nodes.length, variant: 'destructive' },
  ]
  const panelTitle = active ? 'Walkthrough' : step ? 'Step' : transition ? 'Transition' : 'Details'
  const locked = { canUndo: false, canRedo: false, undo, redo } // the flow stays as it is during a walkthrough

  return (
    <div className="app app--flow" data-sheet={sheet} data-tall={tall}>
      <EditorBar workspace="application" theme={theme} onToggleTheme={onToggleTheme}
        history={active ? locked : { canUndo, canRedo, undo, redo }} starts={starts} file={file}
        status={initial ? { title, note: 'Save a copy to keep your changes.' } : { title, note: storageError || 'Autosaved in this browser.' }}
        library={<DesignLibrary suggestedName={title || 'Untitled application'}
          getSnapshot={() => flowSnapshot({ title, nodes, edges, entryId: entry?.id })} />} />

      <ComponentPalette disabled={!!active} onAdd={addStep}>
        <SheetBar title="Add a step" tall={tall} setTall={setTall} onClose={() => setSheet(null)} />
      </ComponentPalette>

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
        <ReactFlow nodes={nodes.map((node) => ({
          ...node,
          className: [
            node.id === active?.id ? 'step--active' : node.id === entry?.id ? 'step--entry' : '',
            !active && flagged.has(node.id) ? 'step--issue' : '',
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
          onNodeClick={() => setSheet('panel')} onEdgeClick={() => setSheet('panel')} onPaneClick={() => { if (!active) setSheet(null) }}
          isValidConnection={({ source, target }) => source !== target} minZoom={0.2} fitView fitViewOptions={{ padding: '6%' }} proOptions={{ hideAttribution: true }}>
          <Background variant={BackgroundVariant.Lines} gap={96} className="grid" />
          <Controls showInteractive={false} />
        </ReactFlow>
        <button type="button" className="fit-view" aria-label="Fit the flow to the screen" onClick={fit}><Icon name="fit" /></button>
        {!nodes.length && <p className="canvas__empty">{compact ? 'Tap Add to place your first step, or open the checkout example from the menu.' : 'Click a step on the left to place it, or open the checkout example.'}</p>}
        {notice && <div className="toast" role="status">{notice}</div>}
      </main>

      <aside className="panel" aria-label={panelTitle}>
        <SheetBar title={panelTitle} tall={tall} setTall={setTall} onClose={() => setSheet(null)} />
        {active ? (
          <div className="inspector">
            <h2 className="panel__title panel__title--wide">Walkthrough</h2>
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
              <IconButton look="raised" icon="back" label="Back" disabled={trail.length < 2} onClick={() => preview(trail[trail.length - 2], trail.slice(0, -2))} />
              <IconButton look="raised" icon="reset" label="Restart" onClick={() => entry && preview(entry.id, [])} />
            </div>
          </div>
        ) : step ? (
          <div className="inspector">
            <div className="flow-row" role="group" aria-label="Step actions">
              <IconButton look="raised" icon="flag" label={entry?.id === step.id ? 'Starting step' : 'Set as starting step'} aria-pressed={entry?.id === step.id}
                disabled={entry?.id === step.id} onClick={() => setEntryId(step.id)} />
              <IconButton look="raised" icon="duplicate" label="Duplicate step" title="Duplicate step (Ctrl+D)" onClick={() => duplicateStep(step)} />
              <IconButton look="raised" icon="trash" label={`Remove step ${step.data.title}`} onClick={() => {
                if (step.id === entryId) setEntryId(undefined)
                removeStep(step.id)
              }} />
            </div>
            <label className="field">
              <span className="field__label"><StepIcon kind={step.data.kind} size={20} /> Type of step</span>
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
            {edges.some((edge) => edge.source === step.id) && (
              <div className="field">
                <span className="field__label">Transitions</span>
                {edges.filter((edge) => edge.source === step.id).map((edge) => (
                  <button key={edge.id} className="btn flow-link" onClick={() => selectTransition(edge.id)}>
                    <strong>{edge.label || 'Continue'}</strong> to {stepName(edge.target)}
                  </button>
                ))}
              </div>
            )}
            <TransitionForm key={step.id} targets={nodes.filter((node) =>
              node.id !== step.id && !edges.some((edge) => edge.source === step.id && edge.target === node.id))}
              onConnect={(target, label) => connect({ source: step.id, target }, label)} />
          </div>
        ) : transition ? (
          <div className="inspector">
            <h2 className="panel__title panel__title--wide">Transition</h2>
            <div className="field-row">
              <label className="field">
                <span className="field__label">Action label</span>
                <input value={transition.label} maxLength={80} onChange={(event) => updateTransition(transition.id, { label: event.target.value })} />
              </label>
              <IconButton icon="trash" label="Remove transition" onClick={() => setEdges((current) => current.filter((edge) => edge.id !== transition.id))} />
            </div>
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
          </div>
        ) : (
          <div className="inspector">
            <label className="field">
              <span className="field__label">Application name</span>
              <input value={title} maxLength={80} placeholder="Application name" onChange={(event) => setTitle(event.target.value)} />
            </label>
            {nodes.length > 0 && (
              <section className="field" aria-label="Flow checks">
                <span className="field__label">Flow checks</span>
                {!issues.length && <p className="field__hint">No problems found.</p>}
                {issues.map((issue) => issue.stepId
                  ? <button key={issue.stepId + issue.message} type="button" className="flow-issue" onClick={() => selectStep(issue.stepId!)}>{issue.message}</button>
                  : <p key={issue.message} className="flow-issue">{issue.message}</p>)}
              </section>
            )}
            <p className="field__hint">Select a step or transition to edit it. To connect two steps, drag from the dot on one step's right or bottom edge to the next, or select a step and add a transition.</p>
          </div>
        )}
      </aside>

      <footer className="readouts flow-bar">
        <IconButton look={active ? 'raised' : 'primary'} icon={active ? 'stop' : 'play'} size={16} label={active ? 'Exit walkthrough' : 'Start walkthrough'} disabled={!entry}
          onClick={() => {
            if (active) {
              setTrail([])
              setSheet(null)
            } else if (entry) preview(entry.id, [])
          }} />
        <IconButton look="raised" icon="tidy" label="Tidy" title="Tidy: arrange steps by their path from the start" disabled={!!active || nodes.length < 2} onClick={tidy} />
        <p className="flow-bar__count">
          {nodes.length} {nodes.length === 1 ? 'step' : 'steps'}, {edges.length} {edges.length === 1 ? 'transition' : 'transitions'}
        </p>
        {!active && nodes.length > 0 && (
          <button type="button" className={`linkish${issues.length ? ' flow-bar__issues' : ''}`} onClick={() => { selectStep(''); setSheet('panel') }}>
            {issues.length ? `${issues.length} ${issues.length === 1 ? 'problem' : 'problems'} to fix` : 'No problems'}
          </button>
        )}
      </footer>

      <Dock items={[
        { label: 'Add', icon: 'add', open: sheet === 'add', onClick: () => setSheet(sheet === 'add' ? null : 'add') },
        { label: panelTitle, icon: 'tune', open: sheet === 'panel', onClick: () => setSheet(sheet === 'panel' ? null : 'panel') },
      ]} />
    </div>
  )
}

function ComponentPalette({ disabled, onAdd, children }: {
  disabled: boolean
  onAdd: (kind: StepKind) => void
  children?: ReactNode
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const groups = componentGroups.map(({ label, components }) =>
    ({ label, components: components.filter(({ kind }) => `${label} ${kind}`.toLowerCase().includes(query)) }))

  return (
    <nav className="palette" aria-label="Application components">
      {children}
      <label className="palette__search">
        <span className="visually-hidden">Search steps</span>
        <input type="search" placeholder="Search steps" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      {groups.map(({ label, components }, i) => components.length > 0 && (
        // key on query so groups reopen to their default when the search is cleared
        <details key={label + (query ? ':q' : '')} className="palette__group" open={!!query || i === 0}>
          <summary>{label} <span className="palette__count">{components.length}</span></summary>
          <div className="palette__items">{components.map(({ kind }) => (
            <button key={kind} type="button" className="palette__item" title={`Add ${kind.toLowerCase()}`}
              disabled={disabled} draggable={!disabled}
              onDragStart={(event) => {
                event.dataTransfer.setData(COMPONENT_DRAG_TYPE, kind)
                event.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => onAdd(kind)}>
              <StepIcon kind={kind} />
              <span>{kind}</span>
            </button>
          ))}</div>
        </details>
      ))}
      {groups.every(({ components }) => !components.length) && <p className="palette__empty">No steps match “{search}”.</p>}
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
      <div className="field-row">
        <label className="field">
          <span className="field__label">Action label</span>
          <input value={label} maxLength={80} placeholder="Continue" onChange={(event) => setLabel(event.target.value)} />
        </label>
        <IconButton look="raised" type="submit" icon="add" label="Connect steps" disabled={!validTarget} />
      </div>
    </form>
  )
}
