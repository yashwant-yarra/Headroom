package engine

import "math"

type NodeState struct {
	In        float64 `json:"in"`        // rps arriving
	Out       float64 `json:"out"`       // rps served
	Util      float64 `json:"util"`      // In / capacity; >1 means overloaded
	Backlog   float64 `json:"backlog"`   // requests waiting
	Dropped   float64 `json:"dropped"`   // rps rejected because the backlog is full
	LatencyMs float64 `json:"latencyMs"` // this node's own latency incl. waiting
}

type RequestMetrics struct {
	RPS        float64 `json:"rps"`
	Throughput float64 `json:"throughput"`
	ErrorRate  float64 `json:"errorRate"`
	LatencyMs  float64 `json:"latencyMs"`
}

type RequestStats struct {
	RequestMetrics
	Synchronous *RequestMetrics `json:"synchronous,omitempty"`
	Queueable   *RequestMetrics `json:"queueable,omitempty"`
}

type State struct {
	T          float64                 `json:"t"`
	ClientRPS  float64                 `json:"clientRps"`
	Throughput float64                 `json:"throughput"` // successful client responses per second
	ErrorRate  float64                 `json:"errorRate"`  // 0..1
	LatencyMs  float64                 `json:"latencyMs"`  // average client response latency
	Nodes      map[string]NodeState    `json:"nodes"`
	Requests   map[string]RequestStats `json:"requests,omitempty"`
	EdgeFlow   []float64               `json:"edgeFlow"` // rps per graph edge, same order as Graph.Edges
}

const (
	maxSlowdown = 20.0 // latency multiplier cap at saturation
	minIdle     = 1 / maxSlowdown
	maxLanes    = MaxRequestTypes * 2
)

type requestFlow struct {
	in, served, servedNow, dropped float64
	path, completed, undropped     float64
}

type requestLane struct {
	share     float64
	queueable bool
	routes    [][]int // source node -> active outgoing edges
}

// Sim holds a validated graph and its running state. Backlogs keep each type's
// queued share so requests keep their routes after passing through a buffer.
type Sim struct {
	g         Graph
	order     []int
	lanes     []requestLane
	asyncLane []int // request type index -> queueable lane, or -1
	edgeTo    []int
	baseRPS   []float64
	rps       []float64
	backlog   [][maxLanes]float64
	flows     [][maxLanes]requestFlow
	t         float64
}

func New(g Graph) (*Sim, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	order, _ := topoOrder(g)
	n := len(g.Nodes)
	s := &Sim{g: g, order: order, edgeTo: make([]int, len(g.Edges)),
		baseRPS: make([]float64, n), rps: make([]float64, n),
		backlog: make([][maxLanes]float64, n), flows: make([][maxLanes]requestFlow, n)}
	idx := make(map[string]int, n)
	for i, node := range g.Nodes {
		idx[node.ID] = i
		if node.Kind == Client {
			s.baseRPS[i], s.rps[i] = node.RPS, node.RPS
		}
	}
	outgoing := make([][]int, n)
	edgeIndex := make(map[Edge]int, len(g.Edges))
	for i, e := range g.Edges {
		outgoing[idx[e.From]] = append(outgoing[idx[e.From]], i)
		s.edgeTo[i] = idx[e.To]
		edgeIndex[e] = i
	}

	if len(g.RequestTypes) == 0 {
		s.lanes = []requestLane{{share: 1, routes: outgoing}}
		return s, nil
	}
	routesFor := func(overrides []Edge, fallback [][]int) [][]int {
		if len(overrides) == 0 {
			return fallback
		}
		routes := make([][]int, n)
		for _, route := range overrides {
			from := idx[route.From]
			routes[from] = append(routes[from], edgeIndex[route])
		}
		for i, custom := range routes {
			if len(custom) == 0 {
				routes[i] = fallback[i]
			}
		}
		return routes
	}
	var weight float64
	for _, req := range g.RequestTypes {
		weight += req.Weight
	}
	s.lanes = make([]requestLane, len(g.RequestTypes), maxLanes)
	s.asyncLane = make([]int, len(g.RequestTypes))
	for i, req := range g.RequestTypes {
		share := req.Weight / weight
		routes := routesFor(req.Routes, outgoing)
		s.lanes[i] = requestLane{share: share * (1 - req.QueueableShare), routes: routes}
		s.asyncLane[i] = -1
		if req.QueueableShare > 0 {
			s.asyncLane[i] = len(s.lanes)
			s.lanes = append(s.lanes, requestLane{
				share: share * req.QueueableShare, queueable: true, routes: routesFor(req.QueueRoutes, routes),
			})
		}
	}
	return s, nil
}

// DesignedRPS is the total client RPS in the graph as drawn.
func (s *Sim) DesignedRPS() float64 {
	var t float64
	for _, r := range s.baseRPS {
		t += r
	}
	return t
}

// SetTotalRPS scales every client so the total equals rps, keeping their ratios.
func (s *Sim) SetTotalRPS(rps float64) {
	if d := s.DesignedRPS(); d > 0 {
		for i, base := range s.baseRPS {
			s.rps[i] = (base / d) * rps
		}
		return
	}
	// No client has traffic: spread evenly.
	var clients int
	for _, n := range s.g.Nodes {
		if n.Kind == Client {
			clients++
		}
	}
	for i, n := range s.g.Nodes {
		if n.Kind == Client {
			s.rps[i] = rps / float64(clients)
		}
	}
}

func capacity(n Node) float64 {
	if n.Kind == Client {
		return math.Inf(1)
	}
	r := n.Replicas
	if r < 1 {
		r = 1
	}
	return n.Capacity * float64(r)
}

// Step advances the simulation by dt seconds.
func (s *Sim) Step(dt float64) State {
	s.t += dt
	nodes := s.g.Nodes
	clear(s.flows)
	st := State{T: s.t, Nodes: make(map[string]NodeState, len(nodes)), EdgeFlow: make([]float64, len(s.g.Edges))}

	for _, i := range s.order {
		n := nodes[i]
		var offered, queued float64
		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			if n.Kind == Client {
				f.in = s.rps[i] * lane.share
			}
			offered += f.in
			queued += s.backlog[i][j]
		}

		mu := capacity(n)
		maxBacklog := n.MaxBacklog
		if maxBacklog <= 0 {
			maxBacklog = mu
		}
		if n.Kind == RateLimiter {
			maxBacklog = 0
		}

		var served, backlog, dropped float64
		if isBroker(n.Kind) {
			served, backlog, dropped = s.serveBroker(i, dt, offered, queued, mu, maxBacklog)
		} else {
			// Non-queue components divide capacity and buffering in proportion
			// to each lane's available traffic.
			available := offered + queued/dt
			served = min(available, mu)
			waiting := max(0, (available-served)*dt)
			backlog = min(waiting, maxBacklog)
			dropped = (waiting - backlog) / dt
			if available > 0 {
				for j := range s.lanes {
					f := &s.flows[i][j]
					fraction := (f.in + s.backlog[i][j]/dt) / available
					f.served, f.dropped = served*fraction, dropped*fraction
					f.servedNow = f.served
					s.backlog[i][j] = backlog * fraction
				}
			}
		}

		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			forward := f.served
			if caches(n.Kind) {
				forward *= 1 - n.HitRate
			}
			outs := lane.routes[i]
			if len(outs) > 0 && splits(n.Kind) {
				forward /= float64(len(outs))
			}
			for _, ei := range outs {
				st.EdgeFlow[ei] += forward
				s.flows[s.edgeTo[ei]][j].in += forward
			}
		}

		var util, latency float64
		if n.Kind != Client {
			util = offered / mu
			latency = n.LatencyMs/math.Max(1-math.Min(util, 1), minIdle) + backlog/mu*1000
		}
		st.Nodes[n.ID] = NodeState{In: offered, Out: served, Util: util, Backlog: backlog, Dropped: dropped, LatencyMs: latency}
	}

	var metrics [maxLanes]RequestMetrics
	for k := len(s.order) - 1; k >= 0; k-- {
		i := s.order[k]
		n := nodes[i]
		for j := range s.lanes {
			s.measurePath(i, j, st.Nodes[n.ID].LatencyMs)
			if n.Kind == Client {
				f, m := s.flows[i][j], &metrics[j]
				m.RPS += f.in
				m.Throughput += f.completed * f.in
				m.ErrorRate += (1 - f.undropped) * f.in
				m.LatencyMs += f.path * f.in
			}
		}
	}

	var all RequestMetrics
	for _, m := range metrics[:len(s.lanes)] {
		all = all.add(m)
	}
	all = all.average()
	st.ClientRPS, st.Throughput, st.ErrorRate, st.LatencyMs = all.RPS, all.Throughput, all.ErrorRate, all.LatencyMs
	if len(s.g.RequestTypes) > 0 {
		st.Requests = make(map[string]RequestStats, len(s.g.RequestTypes))
		for i, req := range s.g.RequestTypes {
			sync := metrics[i]
			stats := RequestStats{RequestMetrics: sync.average()}
			if j := s.asyncLane[i]; j >= 0 {
				async := metrics[j]
				syncStats, asyncStats := sync.average(), async.average()
				stats = RequestStats{RequestMetrics: sync.add(async).average(), Synchronous: &syncStats, Queueable: &asyncStats}
			}
			st.Requests[req.ID] = stats
		}
	}

	return st
}

func isBroker(k Kind) bool { return k == Queue || k == PubSub }

// serveBroker drains already accepted messages first, then uses the remaining
// drain capacity and free buffer for arrivals. Overflow rejects only arrivals.
func (s *Sim) serveBroker(i int, dt, offered, queued, capacity, limit float64) (served, backlog, dropped float64) {
	drained := min(capacity, queued/dt)
	newServed := min(offered, max(0, capacity-drained))
	oldWaiting := max(0, queued-drained*dt)
	newWaiting := (offered - newServed) * dt
	enqueued := min(newWaiting, max(0, limit-oldWaiting))
	dropped = (newWaiting - enqueued) / dt
	for j := range s.lanes {
		f := &s.flows[i][j]
		var oldShare, newShare float64
		if queued > 0 {
			oldShare = s.backlog[i][j] / queued
		}
		if offered > 0 {
			newShare = f.in / offered
		}
		f.servedNow = newServed * newShare
		f.served = drained*oldShare + f.servedNow
		f.dropped = dropped * newShare
		s.backlog[i][j] = oldWaiting*oldShare + enqueued*newShare
	}
	return drained + newServed, oldWaiting + enqueued, dropped
}

// add and average aggregate metrics while latency and error are still weighted sums.
func (m RequestMetrics) add(other RequestMetrics) RequestMetrics {
	return RequestMetrics{RPS: m.RPS + other.RPS, Throughput: m.Throughput + other.Throughput,
		ErrorRate: m.ErrorRate + other.ErrorRate, LatencyMs: m.LatencyMs + other.LatencyMs}
}

func (m RequestMetrics) average() RequestMetrics {
	if m.RPS > 0 {
		m.ErrorRate /= m.RPS
		m.LatencyMs /= m.RPS
	}
	return m
}

// measurePath follows the same routes as the forward pass. For a routing
// component a request takes one edge. For fan-out it needs every dependency.
func (s *Sim) measurePath(i, j int, latency float64) {
	n := s.g.Nodes[i]
	f := &s.flows[i][j]
	lane := s.lanes[j]
	if lane.queueable && isBroker(n.Kind) {
		accepted := 1.0
		if f.in > 0 {
			accepted = max(0, 1-f.dropped/f.in)
		}
		f.path, f.completed, f.undropped = n.LatencyMs, accepted, accepted
		return
	}
	outs := lane.routes[i]
	split := splits(n.Kind)
	down, done, kept := 0.0, 1.0, 1.0
	if split && len(outs) > 0 {
		done, kept = 0, 0
	}
	for _, ei := range outs {
		next := s.flows[s.edgeTo[ei]][j]
		down += next.path
		if split {
			done += next.completed
			kept += next.undropped
		} else {
			done *= next.completed
			kept *= next.undropped
		}
	}
	if split && len(outs) > 0 {
		down /= float64(len(outs))
		done /= float64(len(outs))
		kept /= float64(len(outs))
	}
	if caches(n.Kind) {
		down *= 1 - n.HitRate
		done = n.HitRate + (1-n.HitRate)*done
		kept = n.HitRate + (1-n.HitRate)*kept
	}
	if f.in > 0 {
		// Estimate the outcomes of the current tick. Requests still queued
		// count as neither completed nor dropped.
		servedFraction := min(f.servedNow/f.in, 1)
		done *= servedFraction
		kept = max(0, 1-f.dropped/f.in-servedFraction*(1-kept))
	}
	f.path, f.completed, f.undropped = latency+down, done, kept
}
