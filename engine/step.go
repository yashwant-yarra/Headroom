package engine

import (
	"math"
	"slices"
)

type NodeState struct {
	In        float64 `json:"in"`                // rps arriving
	Out       float64 `json:"out"`               // rps served
	Util      float64 `json:"util"`              // In / capacity; >1 means overloaded
	Backlog   float64 `json:"backlog"`           // requests waiting
	Dropped   float64 `json:"dropped"`           // rps rejected because the backlog is full
	LatencyMs float64 `json:"latencyMs"`         // this node's own latency incl. waiting
	Replicas  float64 `json:"replicas"`          // replicas serving now, after autoscaling
	Retried   float64 `json:"retried,omitempty"` // extra rps from callers retrying

	InProgress  float64 `json:"inProgress,omitempty"` // server: requests held right now, waiting on dependencies included
	LimitRPS    float64 `json:"limitRps,omitempty"`   // req/s it can take now, when that isn't capacity x replicas: a server's limit on requests at once, or a database with shards or read replicas
	AtLimit     bool    `json:"atLimit,omitempty"`    // server: holding as many requests as it can
	BreakerOpen bool    `json:"breakerOpen,omitempty"`
	HitRate     float64 `json:"hitRate,omitempty"`    // cache and CDN: effective hit rate while warming
	Degraded    float64 `json:"degraded,omitempty"`   // share of capacity lost right now
	OthersUtil  float64 `json:"othersUtil,omitempty"` // database with a busier shard, which Util is about: load on each other shard
}

type RequestMetrics struct {
	RPS        float64 `json:"rps"`
	Throughput float64 `json:"throughput"`
	ErrorRate  float64 `json:"errorRate"`
	LatencyMs  float64 `json:"latencyMs"`
	P95Ms      float64 `json:"p95Ms"`
	P99Ms      float64 `json:"p99Ms"`

	streams []stream // response times behind the three figures above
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
	P95Ms      float64                 `json:"p95Ms"`
	P99Ms      float64                 `json:"p99Ms"`
	Nodes      map[string]NodeState    `json:"nodes"`
	Requests   map[string]RequestStats `json:"requests,omitempty"`
	EdgeFlow   []float64               `json:"edgeFlow"`       // rps per graph edge, same order as Graph.Edges
	Time       *TimeSpent              `json:"time,omitempty"` // for the live preview
}

const (
	downSlowdown = 20.0 // latency multiplier while a component is down
	maxLanes     = MaxRequestTypes * 2
	z95, z99     = 1.6449, 2.3263 // standard normal quantiles
)

type requestFlow struct {
	in, served           float64
	path                 delay
	completed, undropped float64
	held, heldBelow      float64 // ms a caller waits on this node, refusals included; and the part spent on its dependencies
}

type requestLane struct {
	share     float64
	queueable bool
	write     bool    // can't use database read replicas
	routes    [][]int // source node -> active outgoing edges
}

// Sim holds a validated graph and its running state.
type Sim struct {
	g         Graph
	order     []int
	lanes     []requestLane
	asyncLane []int // request type index -> queueable lane, or -1
	edgeTo    []int
	baseRPS   []float64
	rps       []float64
	flows     [][maxLanes]requestFlow
	pools     [][]pool // what does the work, per node
	t         float64

	degraded          []float64 // share of capacity lost, per node
	slower            []float64 // times longer each request takes than usual
	replicas          []float64 // replicas serving now
	overFor, underFor []float64 // seconds spent above / below the autoscaling target
	breakerLeft       []float64 // seconds a circuit breaker stays open
	warm              []float64 // cache warmth, 0..1
	edgeLat           []float64 // network latency per edge
	slots             []slots   // requests held at once, for servers
}

const breakerProbe = 0.1 // share of calls an open breaker still lets through to test recovery

func New(g Graph) (*Sim, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	order, _ := topoOrder(g)
	n := len(g.Nodes)
	s := &Sim{g: g, order: order, edgeTo: make([]int, len(g.Edges)),
		baseRPS: make([]float64, n), rps: make([]float64, n),
		flows: make([][maxLanes]requestFlow, n), pools: make([][]pool, n),
		degraded: make([]float64, n), slower: make([]float64, n), replicas: make([]float64, n), overFor: make([]float64, n),
		underFor:    make([]float64, n),
		breakerLeft: make([]float64, n), warm: make([]float64, n), edgeLat: make([]float64, len(g.Edges)),
		slots: make([]slots, n)}
	idx := make(map[string]int, n)
	for i, node := range g.Nodes {
		idx[node.ID] = i
		s.pools[i] = newPools(node)
		s.degraded[i], s.slower[i], s.replicas[i] = node.Degraded, 1, float64(baseReplicas(node))
		if node.WarmupS <= 0 {
			s.warm[i] = 1
		}
		if node.Kind == Client {
			s.baseRPS[i], s.rps[i] = node.RPS, node.RPS
		}
	}
	outgoing := make([][]int, n)
	edgeIndex := make(map[Edge]int, len(g.Edges))
	for i, e := range g.Edges {
		outgoing[idx[e.From]] = append(outgoing[idx[e.From]], i)
		s.edgeTo[i] = idx[e.To]
		s.edgeLat[i] = e.LatencyMs
		edgeIndex[e.key()] = i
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
			routes[from] = append(routes[from], edgeIndex[route.key()])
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
		s.lanes[i] = requestLane{share: share * (1 - req.QueueableShare), write: req.Writes, routes: routes}
		s.asyncLane[i] = -1
		if req.QueueableShare > 0 {
			s.asyncLane[i] = len(s.lanes)
			s.lanes = append(s.lanes, requestLane{
				share: share * req.QueueableShare, queueable: true, write: req.Writes, routes: routesFor(req.QueueRoutes, routes),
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

// SetDegraded sets the share of a node's capacity that is lost (1 = down).
func (s *Sim) SetDegraded(id string, f float64) {
	for i, n := range s.g.Nodes {
		if n.ID == id {
			s.degraded[i] = min(1, max(0, f))
		}
	}
}

func baseReplicas(n Node) int { return max(1, n.Replicas) }

func (n Node) scaleDelay() float64 {
	if n.ScaleDelayS <= 0 {
		return 30
	}
	return n.ScaleDelayS
}

// capacity is what one shard of node i can serve.
func (s *Sim) capacity(i int) float64 {
	n := s.g.Nodes[i]
	if n.Kind == Client {
		return math.Inf(1)
	}
	return n.Capacity * s.replicas[i] * (1 - s.degraded[i]) / s.slower[i]
}

// latency is how long node i works on a request. A slowed component has as many workers as
// before, and each is busy for longer.
func (s *Sim) latency(i int) float64 { return s.g.Nodes[i].LatencyMs * s.slower[i] }

// slotLimit is how many requests a server can hold at once across its replicas, 0 for no limit.
func (s *Sim) slotLimit(i int) float64 {
	n := s.g.Nodes[i]
	if n.Kind != Server {
		return 0
	}
	return float64(n.MaxConcurrent) * s.replicas[i] * (1 - s.degraded[i])
}

// hitRate is a cache's hit rate scaled by how warm it is.
func (s *Sim) hitRate(i int) float64 { return s.g.Nodes[i].HitRate * s.warm[i] }

// answers is the share of a lane's requests that node i answers itself. Writes always go through
// a cache to what is behind it.
func (s *Sim) answers(i int, lane requestLane) float64 {
	if lane.write || !caches(s.g.Nodes[i].Kind) {
		return 0
	}
	return s.hitRate(i)
}

// liveOuts drops edges to downed targets for routing kinds, like a health
// check would, unless every target is down.
func (s *Sim) liveOuts(i int, outs []int) []int {
	if !splits(s.g.Nodes[i].Kind) {
		return outs
	}
	var up []int
	for _, ei := range outs {
		if s.degraded[s.edgeTo[ei]] < 1 {
			up = append(up, ei)
		}
	}
	if len(up) == 0 || len(up) == len(outs) {
		return outs
	}
	return up
}

// autoscale moves replicas toward the target utilization once it has been
// missed for the scale delay.
func (s *Sim) autoscale(i int, util, dt float64) {
	n := s.g.Nodes[i]
	base := baseReplicas(n)
	if n.MaxReplicas <= base || s.degraded[i] >= 1 {
		return
	}
	target, delay := n.TargetUtil, n.scaleDelay()
	if target <= 0 {
		target = 0.7
	}
	switch {
	case util > target:
		s.overFor[i], s.underFor[i] = s.overFor[i]+dt, 0
	case util < target/2:
		s.overFor[i], s.underFor[i] = 0, s.underFor[i]+dt
	default:
		s.overFor[i], s.underFor[i] = 0, 0
	}
	if s.overFor[i] >= delay {
		s.replicas[i] = math.Min(float64(n.MaxReplicas), math.Ceil(s.replicas[i]*util/target))
		s.overFor[i] = 0
	}
	if s.underFor[i] >= delay && s.replicas[i] > float64(base) {
		s.replicas[i]--
		s.underFor[i] = 0
	}
}

// Step advances the simulation by dt seconds.
func (s *Sim) Step(dt float64) State {
	s.t += dt
	nodes := s.g.Nodes
	clear(s.flows)
	st := State{T: s.t, Nodes: make(map[string]NodeState, len(nodes)), EdgeFlow: make([]float64, len(s.g.Edges))}

	for _, i := range s.order {
		n := nodes[i]
		open := s.breakerLeft[i] > 0
		if open {
			s.breakerLeft[i] -= dt
		}
		if s.degraded[i] >= 1 {
			s.warm[i] = 0 // a restart empties the cache
		} else if n.WarmupS > 0 {
			s.warm[i] = min(1, s.warm[i]+dt/n.WarmupS)
		}
		var arriving [maxLanes]float64
		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			if n.Kind == Client {
				f.in = s.rps[i] * lane.share
			}
			arriving[j], f.in = f.in, 0
		}
		ns := NodeState{Replicas: s.replicas[i], BreakerOpen: open, Degraded: s.degraded[i]}
		for p := range s.pools[i] {
			s.serve(i, &s.pools[i][p], &arriving, open, dt, &ns)
		}
		if len(s.pools[i]) > 1 {
			hot, others := s.pools[i][0].util, s.pools[i][1].util
			ns.Util, ns.OthersUtil = max(hot, others), others
		}
		if n.Kind == Database && (n.Shards > 1 || n.ReadReplicas > 0) && ns.Util > 0 {
			ns.LimitRPS = ns.In / ns.Util
		}

		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			forward := f.served * (1 - s.answers(i, lane))
			outs := s.liveOuts(i, lane.routes[i])
			if len(outs) > 0 && splits(n.Kind) {
				forward /= float64(len(outs))
			}
			for _, ei := range outs {
				st.EdgeFlow[ei] += forward
				s.flows[s.edgeTo[ei]][j].in += forward
			}
		}

		held := &s.slots[i]
		ns.InProgress = held.count
		if limit := s.slotLimit(i); limit > 0 {
			ns.AtLimit = held.count >= 0.99*limit
		}
		if caches(n.Kind) {
			ns.HitRate = s.hitRate(i)
		}
		st.Nodes[n.ID] = ns
		if n.Kind != Client {
			s.autoscale(i, ns.Util, dt)
		}
	}

	var metrics [maxLanes]RequestMetrics
	for k := len(s.order) - 1; k >= 0; k-- {
		i := s.order[k]
		n := nodes[i]
		var below float64
		for j := range s.lanes {
			s.measurePath(i, j)
			f := s.flows[i][j]
			below += f.heldBelow * f.in
			if n.Kind == Client {
				m := &metrics[j]
				m.RPS += f.in
				m.Throughput += f.completed * f.in
				m.ErrorRate += (1 - f.undropped) * f.in
				if f.in > 0 {
					m.streams = append(m.streams, stream{f.in, f.path})
				}
			}
		}
		var failed, tried float64
		for p := range s.pools[i] {
			pool := &s.pools[i][p]
			var poolFailed, poolTried float64
			for j := range s.lanes {
				l := pool.lanes[j]
				poolFailed += l.fail * l.in
				poolTried += l.in
			}
			if pool.failed = 0; poolTried > 0 {
				pool.failed = poolFailed / poolTried
			}
			failed, tried = failed+poolFailed, tried+poolTried
		}
		if s.slots[i].below = 0; tried > 0 {
			s.slots[i].below = below / tried / 1000
		}
		if n.BreakerThreshold > 0 && s.breakerLeft[i] <= 0 && tried > 0 && failed/tried > n.BreakerThreshold {
			s.breakerLeft[i] = n.BreakerCooldownS
			if s.breakerLeft[i] <= 0 {
				s.breakerLeft[i] = 10
			}
		}
	}

	var all RequestMetrics
	for _, m := range metrics[:len(s.lanes)] {
		all = all.add(m)
	}
	all = all.average()
	st.ClientRPS, st.Throughput, st.ErrorRate, st.LatencyMs = all.RPS, all.Throughput, all.ErrorRate, all.LatencyMs
	st.P95Ms, st.P99Ms = all.P95Ms, all.P99Ms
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

// add and average aggregate metrics while errors are still weighted sums.
func (m RequestMetrics) add(other RequestMetrics) RequestMetrics {
	m.RPS += other.RPS
	m.Throughput += other.Throughput
	m.ErrorRate += other.ErrorRate
	m.streams = slices.Concat(m.streams, other.streams)
	return m
}

func (m RequestMetrics) average() RequestMetrics {
	if m.RPS > 0 {
		m.ErrorRate /= m.RPS
		m.LatencyMs = meanDelay(m.streams)
		m.P95Ms, m.P99Ms = quantileDelay(m.streams, 0.05, z95), quantileDelay(m.streams, 0.01, z99)
	}
	return m
}

// measurePath follows the same routes as the forward pass. For a routing
// component a request takes one edge. For fan-out it needs every dependency.
func (s *Sim) measurePath(i, j int) {
	n := s.g.Nodes[i]
	f := &s.flows[i][j]
	lane := s.lanes[j]
	if lane.queueable && isBroker(n.Kind) {
		l := &s.pools[i][0].lanes[j]
		accepted := 1.0
		if l.in > 0 {
			accepted = max(0, 1-l.dropped/l.in)
		}
		latency := s.latency(i)
		f.path = delay{mean: latency, variance: latency * latency}
		f.completed, f.undropped, l.fail = accepted, accepted, 1-accepted
		f.held = latency * accepted
		return
	}
	outs := s.liveOuts(i, lane.routes[i])
	split := splits(n.Kind)
	var down delay
	var routes mixture
	done, kept, below := 1.0, 1.0, 0.0
	if split && len(outs) > 0 {
		done, kept = 0, 0
	}
	for _, ei := range outs {
		next := s.flows[s.edgeTo[ei]][j]
		call := next.path.then(delay{mean: s.edgeLat[ei], fixed: s.edgeLat[ei]})
		below += next.held + s.edgeLat[ei]
		if split {
			routes.add(1, call)
			done += next.completed
			kept += next.undropped
		} else {
			down = down.then(call)
			done *= next.completed
			kept *= next.undropped
		}
	}
	if split && len(outs) > 0 {
		down = routes.delay()
		below /= float64(len(outs))
		done /= float64(len(outs))
		kept /= float64(len(outs))
	}
	if hit := s.answers(i, lane); hit > 0 {
		var answers mixture
		answers.add(hit, delay{})
		answers.add(1-hit, down)
		down = answers.delay()
		below *= 1 - hit
		done = hit + (1-hit)*done
		kept = hit + (1-hit)*kept
	}
	f.heldBelow = below
	var paths mixture
	f.completed, f.undropped, f.held = 0, 0, 0
	for p := range s.pools[i] {
		pool := &s.pools[i][p]
		path, held, completed, undropped := pool.outcome(j, n, down, below, done, kept)
		pool.lanes[j].took = path.mean
		f.completed += pool.share * completed
		f.undropped += pool.share * undropped
		f.held += pool.share * held
		if f.path = path; len(s.pools[i]) > 1 {
			paths.add(pool.share, path)
			f.path = paths.delay()
		}
	}
}

// afterQueues is how much queueable work queues and topics pass on, in requests per second, and
// how much of it then fails. Users don't see that: they had their answer once it was queued.
func (s *Sim) afterQueues() (passed, failed float64) {
	for i, n := range s.g.Nodes {
		if !isBroker(n.Kind) {
			continue
		}
		for j, lane := range s.lanes {
			outs := s.liveOuts(i, lane.routes[i])
			if !lane.queueable || len(outs) == 0 {
				continue
			}
			forward := s.flows[i][j].served
			if splits(n.Kind) {
				forward /= float64(len(outs))
			}
			for _, ei := range outs {
				passed += forward
				failed += forward * (1 - s.flows[s.edgeTo[ei]][j].undropped)
			}
		}
	}
	return passed, failed
}
