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
	LimitRPS    float64 `json:"limitRps,omitempty"`   // server: req/s it has room for, when its limit on requests at once matters more than its capacity
	AtLimit     bool    `json:"atLimit,omitempty"`    // server: holding as many requests as it can
	BreakerOpen bool    `json:"breakerOpen,omitempty"`
	HitRate     float64 `json:"hitRate,omitempty"`  // cache and CDN: effective hit rate while warming
	Degraded    float64 `json:"degraded,omitempty"` // share of capacity lost right now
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
	in, served, servedNow, dropped float64
	path                           delay
	completed, undropped           float64
	fail                           float64 // share of attempts that failed
	shed                           float64 // rps refused by an open circuit breaker before serving
	held, heldBelow                float64 // ms a caller waits on this node, refusals included; and the part spent on its dependencies
}

type requestLane struct {
	share     float64
	queueable bool
	write     bool    // can't use database read replicas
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
	delays    []delay // time spent in each node itself
	t         float64

	load              []float64 // steady load that would explain each node's current line of waiting requests
	degraded          []float64 // share of capacity lost, per node
	slower            []float64 // times longer each request takes than usual
	replicas          []float64 // replicas serving now
	overFor, underFor []float64 // seconds spent above / below the autoscaling target
	failPrev          []float64 // share of attempts that failed last tick; drives retries
	attempts          []float64 // tries per request this tick (1 without retries)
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
		backlog: make([][maxLanes]float64, n), flows: make([][maxLanes]requestFlow, n), delays: make([]delay, n),
		load: make([]float64, n), degraded: make([]float64, n), slower: make([]float64, n), replicas: make([]float64, n), overFor: make([]float64, n),
		underFor: make([]float64, n), failPrev: make([]float64, n), attempts: make([]float64, n),
		breakerLeft: make([]float64, n), warm: make([]float64, n), edgeLat: make([]float64, len(g.Edges)),
		slots: make([]slots, n)}
	idx := make(map[string]int, n)
	for i, node := range g.Nodes {
		idx[node.ID] = i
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
	delays := s.delays
	clear(delays)

	for _, i := range s.order {
		n, latency := nodes[i], s.latency(i)
		open := s.breakerLeft[i] > 0
		if open {
			s.breakerLeft[i] -= dt
		}
		if s.degraded[i] >= 1 {
			s.warm[i] = 0 // a restart empties the cache
		} else if n.WarmupS > 0 {
			s.warm[i] = min(1, s.warm[i]+dt/n.WarmupS)
		}
		// Callers retry the share that failed last tick: 1 + p + ... + p^R tries each.
		// An open breaker fails calls fast instead, so nothing is retried.
		s.attempts[i] = 1
		if n.Kind != Client && !open {
			for k, p := 1, s.failPrev[i]; k <= n.Retries; k++ {
				s.attempts[i] += math.Pow(p, float64(k))
			}
		}
		var offered, queued, reads, shed float64
		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			if n.Kind == Client {
				f.in = s.rps[i] * lane.share
			}
			f.in *= s.attempts[i]
			if open {
				f.shed = f.in * (1 - breakerProbe)
				f.in -= f.shed
				shed += f.shed
			}
			offered += f.in
			queued += s.backlog[i][j]
			if !lane.write {
				reads += f.in
			}
		}

		mu := s.capacity(i)
		if n.Kind == Database && n.ReadReplicas > 0 {
			// shortcut: read replicas add capacity for reads only, overflow reads use the
			// primary, and there is no replication lag. Model separate pools if lag matters.
			mu += min(reads, n.Capacity*float64(n.ReadReplicas)*(1-s.degraded[i])/s.slower[i])
		}
		maxBacklog := n.MaxBacklog
		if maxBacklog <= 0 {
			maxBacklog = mu
		}
		if n.Kind == RateLimiter {
			maxBacklog = 0
		}
		held := &s.slots[i]
		full := mu // req/s with every worker busy
		if limit := s.slotLimit(i); limit > 0 && mu > 0 {
			mu = min(mu, held.admit(limit, latency, dt))
			held.full = mu < full && offered+queued/dt > mu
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

		var util, limitRPS float64
		switch {
		case n.Kind == Client:
		case mu <= 0: // down: anything arriving waits for good
			s.load[i], held.count = 0, 0
			delays[i] = delay{mean: n.LatencyMs * downSlowdown}
			if offered > 0 {
				util = 1
			}
		default:
			util = offered / mu
			each := n.Capacity * (1 - s.degraded[i]) / s.slower[i]
			replicas := full / each
			q := newQueue(each, latency, replicas)
			if n.Kind == Server {
				held.hold(served, latency, dt)
			}
			if limit := s.slotLimit(i); limit > 0 && held.count/limit > offered/full {
				// Requests line up for a free slot instead of a free worker.
				util = max(util, held.count/limit)
				limitRPS = offered / util
				q = newQueue(limit/held.seconds(latency)/replicas, held.seconds(latency)*1000, replicas)
			}
			s.load[i] = q.settle(s.load[i], util, backlog/replicas, dt)
			room := max(0, maxBacklog-backlog) / mu * 1000
			overflow := backlog / mu * 1000
			delays[i] = delay{latency, latency * latency, 0}.
				then(q.wait(s.load[i], util, room)).then(delay{mean: overflow, fixed: overflow})
		}
		ns := NodeState{In: offered + shed, Out: served, Util: util, Backlog: backlog, Dropped: dropped + shed, LatencyMs: delays[i].mean,
			Replicas: s.replicas[i], Retried: offered * (1 - 1/s.attempts[i]), BreakerOpen: open, Degraded: s.degraded[i],
			InProgress: held.count, LimitRPS: limitRPS}
		if limit := s.slotLimit(i); limit > 0 {
			ns.AtLimit = held.count >= 0.99*limit
		}
		if caches(n.Kind) {
			ns.HitRate = s.hitRate(i)
		}
		st.Nodes[n.ID] = ns
		if n.Kind != Client {
			s.autoscale(i, util, dt)
		}
	}

	var metrics [maxLanes]RequestMetrics
	for k := len(s.order) - 1; k >= 0; k-- {
		i := s.order[k]
		n := nodes[i]
		var failed, tried, below float64
		for j := range s.lanes {
			s.measurePath(i, j, delays[i])
			f := s.flows[i][j]
			failed += f.fail * f.in
			tried += f.in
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
		if tried > 0 {
			s.failPrev[i] = failed / tried
			s.slots[i].below = below / tried / 1000
		} else {
			s.failPrev[i] = 0
			s.slots[i].below = 0
		}
		if n.BreakerThreshold > 0 && s.breakerLeft[i] <= 0 && s.failPrev[i] > n.BreakerThreshold {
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
func (s *Sim) measurePath(i, j int, own delay) {
	n := s.g.Nodes[i]
	f := &s.flows[i][j]
	lane := s.lanes[j]
	if lane.queueable && isBroker(n.Kind) {
		accepted := 1.0
		if f.in > 0 {
			accepted = max(0, 1-f.dropped/f.in)
		}
		latency := s.latency(i)
		f.path = delay{mean: latency, variance: latency * latency}
		f.completed, f.undropped, f.fail = accepted, accepted, 1-accepted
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
	if f.in > 0 {
		// Estimate the outcomes of the current tick. Requests still queued
		// count as neither completed nor dropped.
		servedFraction := min(f.servedNow/f.in, 1)
		done *= servedFraction
		kept = max(0, 1-f.dropped/f.in-servedFraction*(1-kept))
	}
	path := own.then(down)
	held := own.mean + below
	if n.TimeoutMs > 0 {
		var late float64
		late, path = path.giveUp(n.TimeoutMs)
		held = min(held, path.mean)
		done *= 1 - late
		kept *= 1 - late
	}
	if f.in > 0 { // refused calls come straight back
		held *= (f.in - f.dropped) / (f.in + f.shed)
	}
	f.fail = 1 - kept // per attempt, among calls the breaker let through
	if f.shed > 0 {
		// Calls refused by an open breaker fail at once.
		let := f.in / (f.in + f.shed)
		done, kept = done*let, kept*let
	}
	if n.Retries > 0 && f.shed == 0 {
		// Retries recover all but p^(R+1) of the failures and add tries to the path.
		// Callers don't retry while the breaker is open, so refused calls stay failed.
		recovered := (1 - kept) - math.Pow(1-kept, float64(n.Retries+1))
		done, kept = min(1, done+recovered), min(1, kept+recovered)
		square, p := 0.0, 1.0
		for k := range n.Retries + 1 {
			square += float64(2*k+1) * p
			p *= s.failPrev[i]
		}
		path = path.repeated(s.attempts[i], max(0, square-s.attempts[i]*s.attempts[i]))
		held *= s.attempts[i]
	}
	f.path, f.completed, f.undropped = path, done, kept
	f.held, f.heldBelow = held, below
}
