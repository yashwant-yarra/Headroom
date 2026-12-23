package engine

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"slices"
)

// Measurement is what a real load test saw at one level of traffic, or what the simulator
// expects there. A latency of 0 or no error rate means it wasn't measured.
type Measurement struct {
	RPS       float64  `json:"rps"`
	LatencyMs float64  `json:"latencyMs,omitempty"` // average
	P95Ms     float64  `json:"p95Ms,omitempty"`
	P99Ms     float64  `json:"p99Ms,omitempty"`
	ErrorRate *float64 `json:"errorRate,omitempty"`
}

// Setting is a new value for one setting of a component.
type Setting struct {
	Node  string  `json:"node"`
	Field string  `json:"field"`
	Value float64 `json:"value"`
}

// FitReport says how to set a design up so that it behaves like the measurements.
type FitReport struct {
	Settings     []Setting     `json:"settings"`
	Expected     []Measurement `json:"expected"`               // what the design then does at each measured level of traffic
	LatencyOff   float64       `json:"latencyOff"`             // typical difference between measured and expected latency, as a share
	CapacityLow  float64       `json:"capacityLow"`            // capacities that explain the measurements about as well
	CapacityHigh float64       `json:"capacityHigh,omitempty"` // 0 when nothing measured says how much more it can take
}

const (
	MaxMeasurements = 200
	roomToSpare     = 0.7  // how busy other components can be while the fitted one fills up first
	fitWork         = 3800 // measurements x size of the design that a fit follows: this bounds what it can cost
	widest          = 20.0 // a capacity this many times the highest traffic measured is as good as any larger one
)

// FitTo finds the capacity and base latency of one component that explain measurements. With
// alone, they were taken on the component itself. Otherwise they are what users of the whole
// design saw while that component was the first to fill up: then every base latency
// changes by the same factor, because the total says nothing about which part was slow.
// Autoscaling, failures and warm-up are left out: replicas count as they are set.
func FitTo(g Graph, id string, alone bool, rows []Measurement) (FitReport, error) {
	if err := g.Validate(); err != nil {
		return FitReport{}, err
	}
	at := slices.IndexFunc(g.Nodes, func(n Node) bool { return n.ID == id })
	if at < 0 || g.Nodes[at].Kind == Client || isBroker(g.Nodes[at].Kind) {
		return FitReport{}, errors.New("choose a component that answers requests, not users, a queue or a topic")
	}
	if len(rows) < 2 || len(rows) > MaxMeasurements {
		return FitReport{}, fmt.Errorf("enter 2..%d measurements", MaxMeasurements)
	}
	timed := false
	for _, m := range rows {
		if !(m.RPS > 0 && m.RPS <= 1e6) || !(m.LatencyMs >= 0 && m.P95Ms >= 0 && m.P99Ms >= 0 && m.LatencyMs+m.P95Ms+m.P99Ms <= 1e8) ||
			m.ErrorRate != nil && !(*m.ErrorRate >= 0 && *m.ErrorRate <= 1) {
			return FitReport{}, errors.New("measurements need traffic of up to 1e6 rps, latencies of 0 or more, and failures of 0..1")
		}
		timed = timed || m.LatencyMs+m.P95Ms+m.P99Ms > 0
	}
	if !timed {
		return FitReport{}, errors.New("enter a latency for at least one level of traffic")
	}

	f := &fit{node: at, rows: slices.Clone(rows)}
	f.g = Graph{Nodes: slices.Clone(g.Nodes), Edges: g.Edges, RequestTypes: g.RequestTypes}
	if alone {
		f.g = Graph{Nodes: []Node{{ID: "client:" + id, Kind: Client, RPS: 1}, g.Nodes[at]}, Edges: []Edge{{From: "client:" + id, To: id}}}
		if len(f.g.Nodes[0].ID) > 64 {
			f.g.Nodes[0].ID, f.g.Edges[0].From = "client:", "client:"
		}
		for _, req := range g.RequestTypes { // same mix of reads and writes
			f.g.RequestTypes = append(f.g.RequestTypes, RequestType{ID: req.ID, Label: req.Label, Weight: req.Weight, Writes: req.Writes})
		}
		f.node = 1
		n := &f.g.Nodes[1]
		n.TimeoutMs, n.Retries, n.BreakerThreshold = 0, 0, 0 // those are its callers'
	}
	for i := range f.g.Nodes {
		n := &f.g.Nodes[i]
		n.MaxReplicas, n.Degraded, n.WarmupS = 0, 0, 0
	}
	slices.SortStableFunc(f.rows, func(a, b Measurement) int { return cmp.Compare(a.RPS, b.RPS) })
	size := (len(f.g.Nodes) + len(f.g.Edges)) * (5 + len(f.g.RequestTypes)) / 5
	f.rows = thin(f.rows, max(4, min(30, fitWork/size)))

	served := 0.0
	for _, m := range f.rows {
		if m.ErrorRate == nil {
			served = max(served, m.RPS)
		} else {
			served = max(served, m.RPS*(1-*m.ErrorRate))
			f.buffer = f.buffer || *m.ErrorRate > breakingError && m.LatencyMs+m.P95Ms+m.P99Ms > 0
		}
	}
	out := FitReport{}
	busy := f.needed(served)
	for i, n := range f.g.Nodes {
		if i != f.node && n.Kind != Client && busy[i] > roomToSpare {
			f.g.Nodes[i].Capacity = min(1e7, rounded(n.Capacity*busy[i]/roomToSpare))
			out.Settings = append(out.Settings, Setting{n.ID, "capacity", f.g.Nodes[i].Capacity})
		}
	}
	if busy[f.node] <= 0 {
		return FitReport{}, errors.New("no traffic reaches that component")
	}
	// full is the capacity, as a log of the change to it, that is just enough for the traffic served.
	full := math.Log(busy[f.node])

	best := math.Inf(1)
	var x [3]float64
	for _, spare := range []float64{0.9, 1, 1.03, 1.08, 1.15, 1.3, 1.6, 2.5, 5, widest} {
		try := [3]float64{full + math.Log(spare)}
		try[1] = f.pace(try)
		if tried, miss := f.improve(try, true, 4); miss < best {
			x, best = tried, miss
		}
	}
	x, best = f.improve(x, true, 12)

	// How far can the capacity move before the measurements clearly disagree?
	free := 2.0
	if f.buffer {
		free++
	}
	allowed := best + 4*max(0.125, best/max(1, float64(f.count())-free))
	edge := func(to float64) (float64, bool) {
		in, out := x[0], to
		far := x
		far[0] = to
		if _, miss := f.improve(far, false, 3); miss <= allowed {
			return to, false
		}
		for range 6 {
			mid := x
			mid[0] = (in + out) / 2
			if _, miss := f.improve(mid, false, 3); miss <= allowed {
				in = mid[0]
			} else {
				out = mid[0]
			}
		}
		return in, true
	}
	n := f.g.Nodes[f.node]
	low, _ := edge(min(x[0], full) - math.Log(2))
	high, bounded := edge(max(x[0], full+math.Log(widest)))
	out.CapacityLow = rounded(n.Capacity * math.Exp(low))
	switch {
	case bounded: // the middle, as the measurements don't tell these apart
		out.CapacityHigh = rounded(n.Capacity * math.Exp(high))
		x[0] = (low + high) / 2
	case low <= 0: // nothing contradicts the capacity it is set to
		x[0] = 0
	default:
		x[0] = low
	}
	x, _ = f.improve(x, false, 6)

	fitted := f.design(x)
	for i, n := range fitted.Nodes {
		was := f.g.Nodes[i]
		if i == f.node && n.Capacity != was.Capacity {
			out.Settings = append(out.Settings, Setting{n.ID, "capacity", n.Capacity})
		}
		if n.Kind != Client && n.LatencyMs != was.LatencyMs {
			out.Settings = append(out.Settings, Setting{n.ID, "latencyMs", n.LatencyMs})
		}
		if i == f.node && f.buffer {
			out.Settings = append(out.Settings, Setting{n.ID, "maxBacklog", n.MaxBacklog})
		}
	}
	var off, count float64
	for _, m := range rows {
		st := steadyState(fitted, m.RPS)
		want := Measurement{RPS: m.RPS, LatencyMs: st.LatencyMs, P95Ms: st.P95Ms, P99Ms: st.P99Ms, ErrorRate: &st.ErrorRate}
		out.Expected = append(out.Expected, want)
		for _, pair := range [][2]float64{{m.LatencyMs, want.LatencyMs}, {m.P95Ms, want.P95Ms}, {m.P99Ms, want.P99Ms}} {
			if pair[0] > 0 && pair[1] > 0 {
				off += math.Abs(math.Log(pair[1] / pair[0]))
				count++
			}
		}
	}
	out.LatencyOff = math.Expm1(off / max(1, count))
	return out, nil
}

// fit looks for the settings that explain measurements. A candidate x is, as logs, the change
// to the component's capacity, the change to base latency, and the change to its buffer.
type fit struct {
	g      Graph
	node   int
	rows   []Measurement
	buffer bool // whether the measurements say something about the buffer
}

func (f *fit) design(x [3]float64) Graph {
	g := f.g
	g.Nodes = slices.Clone(f.g.Nodes)
	for i := range g.Nodes {
		if n := &g.Nodes[i]; n.Kind != Client {
			n.LatencyMs = min(1e4, rounded(n.LatencyMs*math.Exp(x[1])))
		}
	}
	n := &g.Nodes[f.node]
	n.Capacity = min(1e7, max(1e-6, rounded(n.Capacity*math.Exp(x[0]))))
	if f.buffer {
		n.MaxBacklog = min(1e7, max(1, math.Round(rounded(f.waiting(n)*math.Exp(x[2])))))
	}
	return g
}

// waiting is how many requests the buffer of a component as large as n holds, before any change to it.
func (f *fit) waiting(n *Node) float64 {
	if was := f.g.Nodes[f.node]; was.MaxBacklog > 0 {
		return was.MaxBacklog
	}
	return n.Capacity * float64(baseReplicas(*n)) * float64(max(1, n.Shards))
}

func (f *fit) at(rps float64, x [3]float64) State { return steadyState(f.design(x), rps) }

// needed is how busy each component would be, over 1 for more than it can take, if everything
// in front of it let all the traffic through.
func (f *fit) needed(rps float64) []float64 {
	g := f.g
	g.Nodes = slices.Clone(f.g.Nodes)
	for i := range g.Nodes {
		if n := &g.Nodes[i]; n.Kind != Client {
			n.Capacity, n.MaxConcurrent = 1e7, 0
		}
	}
	st := steadyState(g, rps)
	busy := make([]float64, len(g.Nodes))
	for i, n := range f.g.Nodes {
		if n.Kind != Client {
			busy[i] = st.Nodes[n.ID].Util * g.Nodes[i].Capacity / n.Capacity
		}
	}
	return busy
}

// pace is the change in base latency that explains the quietest measurement.
func (f *fit) pace(x [3]float64) float64 {
	for _, m := range f.rows {
		st := f.at(m.RPS, x)
		for _, pair := range [][2]float64{{m.LatencyMs, st.LatencyMs}, {m.P95Ms, st.P95Ms}, {m.P99Ms, st.P99Ms}} {
			if pair[0] > 0 && pair[1] > 0 {
				return math.Log(pair[0] / pair[1])
			}
		}
	}
	return 0
}

func (f *fit) count() (n int) {
	for _, m := range f.rows {
		for _, v := range []float64{m.LatencyMs, m.P95Ms, m.P99Ms} {
			if v > 0 {
				n++
			}
		}
		if m.ErrorRate != nil {
			n++
		}
	}
	return n
}

// misses compares the design with each measurement. 10% off in latency counts as 1, as does a
// failure rate 2 points off. Large misses count for less, so that one odd measurement, or
// one taken on the brink of overload, doesn't decide everything.
func (f *fit) misses(x [3]float64) []float64 {
	var out []float64
	g := f.design(x)
	add := func(miss float64) {
		soft := math.Sqrt(2 * (math.Sqrt(1+miss*miss) - 1))
		out = append(out, math.Copysign(soft, miss))
	}
	for _, m := range f.rows {
		st := steadyState(g, m.RPS)
		for _, pair := range [][2]float64{{m.LatencyMs, st.LatencyMs}, {m.P95Ms, st.P95Ms}, {m.P99Ms, st.P99Ms}} {
			if pair[0] > 0 {
				add(math.Log(max(pair[1], 1e-3)/pair[0]) / 0.1)
			}
		}
		if m.ErrorRate != nil {
			add((st.ErrorRate - *m.ErrorRate) / 0.02)
		}
	}
	return out
}

// improve moves x toward the measurements with the Levenberg-Marquardt method and returns how
// far it still misses them. It keeps the capacity unless told it can move.
func (f *fit) improve(x [3]float64, capacity bool, rounds int) ([3]float64, float64) {
	var free []int
	if capacity {
		free = append(free, 0)
	}
	free = append(free, 1)
	if f.buffer {
		free = append(free, 2)
	}
	now := f.misses(x)
	total := squares(now) / 2
	damping := 0.01
	const nudge = 0.02 // settings are rounded, so smaller changes may not show
	for range rounds {
		slopes := make([][]float64, len(free))
		for k, p := range free {
			moved := x
			moved[p] += nudge
			slopes[k] = f.misses(moved)
			for i := range slopes[k] {
				slopes[k][i] = (slopes[k][i] - now[i]) / nudge
			}
		}
		better := false
		for range 4 {
			moved := x
			for k, step := range solve(slopes, now, damping) {
				moved[free[k]] -= max(-1, min(1, step))
			}
			misses := f.misses(moved)
			if left := squares(misses) / 2; left < total {
				better = total-left > 1e-3*total
				x, now, total, damping = moved, misses, left, damping/5
				break
			}
			damping *= 8
		}
		if !better {
			break
		}
	}
	return x, total
}

func squares(v []float64) (sum float64) {
	for _, x := range v {
		sum += x * x
	}
	return sum
}

// solve returns the damped least squares step for up to three settings.
func solve(slopes [][]float64, misses []float64, damping float64) []float64 {
	n := len(slopes)
	m := make([][]float64, n)
	for a := range n {
		m[a] = make([]float64, n+1)
		for i, miss := range misses {
			for b := range n {
				m[a][b] += slopes[a][i] * slopes[b][i]
			}
			m[a][n] += slopes[a][i] * miss
		}
	}
	for a := range n {
		m[a][a] += damping*m[a][a] + 1e-9
	}
	for a := range n { // the matrix is positive definite, so no pivoting
		for b := range n {
			if a == b {
				continue
			}
			by := m[b][a] / m[a][a]
			for c := a; c <= n; c++ {
				m[b][c] -= by * m[a][c]
			}
		}
	}
	out := make([]float64, n)
	for a := range n {
		out[a] = m[a][n] / m[a][a]
	}
	return out
}

// steadyState is how a valid design does once it has had time to settle.
func steadyState(g Graph, rps float64) State {
	s, err := New(g)
	if err != nil {
		return State{Nodes: map[string]NodeState{}}
	}
	s.SetTotalRPS(rps)
	st := s.Step(longStep)
	for range 15 {
		was := st
		if st = s.Step(longStep); change(was, st) < 1e-5 {
			break
		}
	}
	return st
}

// thin keeps at most n measurements, spread evenly.
func thin(rows []Measurement, n int) []Measurement {
	if len(rows) <= n {
		return rows
	}
	kept := make([]Measurement, n)
	for i := range kept {
		kept[i] = rows[i*(len(rows)-1)/(n-1)]
	}
	return kept
}

// rounded keeps three digits: measurements don't support more.
func rounded(v float64) float64 {
	if v <= 0 {
		return 0
	}
	digits := math.Pow(10, 2-math.Floor(math.Log10(v)))
	return math.Round(v*digits) / digits
}
