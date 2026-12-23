package engine

import (
	"errors"
	"fmt"
	"math"
	"slices"
)

type Profile struct {
	Type      string   `json:"type"` // ramp | spike | soak | day | custom
	StartRPS  float64  `json:"startRps"`
	PeakRPS   float64  `json:"peakRps"`
	DurationS float64  `json:"durationS"`
	Outages   []Outage `json:"outages,omitempty"` // what goes wrong during the test

	Points [][2]float64 `json:"points,omitempty"` // custom: [seconds, req/s] pairs in order of time, joined by straight lines
}

const (
	maxDuration        = 24 * 3600.0
	maxPoints          = 1500     // a day, minute by minute, with some room
	spikeFrom, spikeTo = 0.3, 0.5 // when a spike holds its peak, as shares of the test
)

// Outage is trouble with one component for part of a test. It is down unless Lost or Slower
// says it only struggles.
type Outage struct {
	Node   string  `json:"node"`
	AtS    float64 `json:"atS"`
	ForS   float64 `json:"forS"`
	Lost   float64 `json:"lost,omitempty"`   // share of its capacity lost
	Slower float64 `json:"slower,omitempty"` // times longer each request takes, which cuts its capacity by as much
}

const maxOutages = 10

func (o Outage) validate(durationS float64) error {
	if math.IsNaN(o.AtS) || math.IsNaN(o.ForS) || o.AtS < 0 || o.ForS <= 0 || o.AtS >= durationS {
		return errors.New("an outage must start within the test and last more than 0s")
	}
	if math.IsNaN(o.Lost) || o.Lost < 0 || o.Lost > 1 {
		return errors.New("an outage can take 0..1 of a component's capacity")
	}
	if math.IsNaN(o.Slower) || o.Slower != 0 && (o.Slower < 1 || o.Slower > 100) {
		return errors.New("an outage can make a component 1..100 times slower")
	}
	return nil
}

// apply adds the outage to what a component has already lost.
func (o Outage) apply(lost, slower float64) (float64, float64) {
	if o.Lost == 0 && o.Slower <= 1 {
		return 1, slower
	}
	return lost + (1-lost)*o.Lost, slower * max(1, o.Slower)
}

type Sample struct {
	T          float64 `json:"t"`
	RPS        float64 `json:"rps"`
	Throughput float64 `json:"throughput"`
	ErrorRate  float64 `json:"errorRate"`
	LatencyMs  float64 `json:"latencyMs"`
	P99Ms      float64 `json:"p99Ms"`
}

type RequestReport struct {
	ID    string  `json:"id"`
	Label string  `json:"label"`
	Share float64 `json:"share"`
	RequestSummary
	QueueableShare float64         `json:"queueableShare,omitempty"`
	Synchronous    *RequestSummary `json:"synchronous,omitempty"`
	Queueable      *RequestSummary `json:"queueable,omitempty"`
}

type RequestSummary struct {
	PeakRPS         float64 `json:"peakRps"`
	MaxErrorRate    float64 `json:"maxErrorRate"`
	PeakLatencyMs   float64 `json:"peakLatencyMs"`
	PeakP99Ms       float64 `json:"peakP99Ms"`
	FinalThroughput float64 `json:"finalThroughput"`
}

func (r *RequestSummary) record(m RequestMetrics) {
	r.PeakRPS = max(r.PeakRPS, m.RPS)
	r.MaxErrorRate = max(r.MaxErrorRate, m.ErrorRate)
	r.PeakLatencyMs = max(r.PeakLatencyMs, m.LatencyMs)
	r.PeakP99Ms = max(r.PeakP99Ms, m.P99Ms)
	r.FinalThroughput = m.Throughput
}

type Report struct {
	Profile         Profile            `json:"profile"`
	Series          []Sample           `json:"series"` // one per second, at spike transitions and at the end; tests over 10 minutes have up to 600, each the worst moment of its stretch
	PeakUtil        map[string]float64 `json:"peakUtil"`
	FirstSaturated  string             `json:"firstSaturated,omitempty"` // node that hit 100% first
	SaturatedAtRPS  float64            `json:"saturatedAtRps,omitempty"`
	BreakingRPS     float64            `json:"breakingRps,omitempty"` // client RPS when errors first passed 1%
	BreakingAtS     float64            `json:"breakingAtS,omitempty"`
	MaxErrorRate    float64            `json:"maxErrorRate"`
	PeakLatencyMs   float64            `json:"peakLatencyMs"`
	PeakP99Ms       float64            `json:"peakP99Ms"`
	Slowest         *Slowest           `json:"slowest,omitempty"`      // where the time went when responses took longest
	PeakReplicas    map[string]float64 `json:"peakReplicas,omitempty"` // autoscaled components only
	MeanIn          map[string]float64 `json:"meanIn,omitempty"`       // average requests per second that reached each component
	MeanReplicas    map[string]float64 `json:"meanReplicas,omitempty"` // autoscaled components only
	AtLimit         []string           `json:"atLimit,omitempty"`      // servers that held as many requests at once as they can
	LostQueued      float64            `json:"lostQueued,omitempty"`   // share of queued work that failed later, after users had their answer; the error rates leave it out
	LeftInQueues    float64            `json:"leftInQueues,omitempty"` // requests still waiting in queues and topics at the end
	FinalLatencyMs  float64            `json:"finalLatencyMs"`
	FinalThroughput float64            `json:"finalThroughput"`
	RequestTypes    []RequestReport    `json:"requestTypes,omitempty"`
}

const (
	tick          = 0.1
	breakingError = 0.01
)

func (p Profile) Validate() error {
	switch p.Type {
	case "ramp", "spike", "soak", "day":
	case "custom":
		if len(p.Points) < 2 || len(p.Points) > maxPoints {
			return fmt.Errorf("custom traffic needs 2..%d points", maxPoints)
		}
		before := math.Inf(-1)
		for _, at := range p.Points {
			if !(at[0] >= 0 && at[0] <= maxDuration && at[0] > before && at[1] >= 0 && at[1] <= 1e6) {
				return errors.New("custom traffic needs points in order of time, within a day, at 0..1e6 rps")
			}
			before = at[0]
		}
	default:
		return fmt.Errorf("unknown profile type %q", p.Type)
	}
	if math.IsNaN(p.DurationS) || p.DurationS < 1 || p.DurationS > maxDuration {
		return fmt.Errorf("duration must be 1..%gs", maxDuration)
	}
	for _, v := range []float64{p.StartRPS, p.PeakRPS} {
		if math.IsNaN(v) || v < 0 || v > 1e6 {
			return fmt.Errorf("rps must be 0..1e6")
		}
	}
	if len(p.Outages) > maxOutages {
		return fmt.Errorf("at most %d outages are supported", maxOutages)
	}
	for _, o := range p.Outages {
		if err := o.validate(p.DurationS); err != nil {
			return err
		}
	}
	return nil
}

// target is the total client RPS at time t.
func (p Profile) target(t float64) float64 {
	switch p.Type {
	case "ramp":
		return p.StartRPS + (p.PeakRPS-p.StartRPS)*t/p.DurationS
	case "spike":
		if t >= p.DurationS*spikeFrom && t < p.DurationS*spikeTo {
			return p.PeakRPS
		}
		return p.StartRPS
	case "day": // quietest at both ends, busiest halfway
		return p.StartRPS + (p.PeakRPS-p.StartRPS)*(1-math.Cos(2*math.Pi*t/p.DurationS))/2
	case "custom":
		i := p.after(t)
		if i == 0 || p.Points[i][0] <= t { // before the first point or after the last
			return p.Points[i][1]
		}
		a, b := p.Points[i-1], p.Points[i]
		return a[1] + (b[1]-a[1])*(t-a[0])/(b[0]-a[0])
	default:
		return p.PeakRPS
	}
}

// after is the index of the first custom point later than t, or of the last point.
func (p Profile) after(t float64) int {
	i, _ := slices.BinarySearchFunc(p.Points, t, func(at [2]float64, t float64) int {
		if at[0] <= t {
			return -1
		}
		return 1
	})
	return min(i, len(p.Points)-1)
}

// Run drives the graph through a traffic profile and summarizes what broke.
func Run(g Graph, p Profile) (Report, error) { return run(g, p, nil) }

// run is Run for callers that look at every step. The test ends early once look returns false.
func run(g Graph, p Profile, look func(*Sim, State) bool) (Report, error) {
	if err := p.Validate(); err != nil {
		return Report{}, err
	}
	s, err := New(g)
	if err != nil {
		return Report{}, err
	}
	if !slices.ContainsFunc(g.Nodes, func(n Node) bool { return n.Kind == Client }) {
		return Report{}, errors.New("nothing sends traffic in this design: add a Users component")
	}
	troubled := map[int][]Outage{} // by node index
	for _, o := range p.Outages {
		i := slices.IndexFunc(g.Nodes, func(n Node) bool { return n.ID == o.Node })
		if i < 0 || g.Nodes[i].Kind == Client {
			return Report{}, fmt.Errorf("outage node %q is not a component in the graph", o.Node)
		}
		troubled[i] = append(troubled[i], o)
	}
	r := Report{Profile: p, PeakUtil: map[string]float64{}, MeanIn: map[string]float64{}}
	for i, req := range g.RequestTypes {
		summary := RequestReport{ID: req.ID, Label: req.Label, Share: s.lanes[i].share, QueueableShare: req.QueueableShare}
		if j := s.asyncLane[i]; j >= 0 {
			summary.Share += s.lanes[j].share
			summary.Synchronous, summary.Queueable = &RequestSummary{}, &RequestSummary{}
		}
		r.RequestTypes = append(r.RequestTypes, summary)
	}
	var st State
	clock := pace{p: p}
	every := max(1, p.DurationS/shortTest) // seconds between samples
	var worst Sample                       // of a long test, since the last sample
	var queued, lost float64
	lastTarget := p.target(0)
	for t := 0.0; t < p.DurationS; {
		before := t
		t = clock.next(s, st)
		dt := t - before
		target := p.target(t)
		s.SetTotalRPS(target)
		for i, outages := range troubled {
			s.degraded[i], s.slower[i] = g.Nodes[i].Degraded, 1
			for _, o := range outages {
				if t > o.AtS && t <= o.AtS+o.ForS {
					s.degraded[i], s.slower[i] = o.apply(s.degraded[i], s.slower[i])
				}
			}
		}
		st = s.Step(dt)
		if look != nil && !look(s, st) {
			break
		}
		for _, n := range g.Nodes {
			u := st.Nodes[n.ID].Util
			r.MeanIn[n.ID] += st.Nodes[n.ID].In * dt / p.DurationS
			r.PeakUtil[n.ID] = math.Max(r.PeakUtil[n.ID], u)
			if n.MaxReplicas > baseReplicas(n) {
				if r.PeakReplicas == nil {
					r.PeakReplicas, r.MeanReplicas = map[string]float64{}, map[string]float64{}
				}
				r.MeanReplicas[n.ID] += st.Nodes[n.ID].Replicas * dt / p.DurationS
				r.PeakReplicas[n.ID] = math.Max(r.PeakReplicas[n.ID], st.Nodes[n.ID].Replicas)
			}
			if st.Nodes[n.ID].AtLimit && !slices.Contains(r.AtLimit, n.ID) {
				r.AtLimit = append(r.AtLimit, n.ID)
			}
			if r.FirstSaturated == "" && n.Kind != Client && u >= 1 {
				r.FirstSaturated, r.SaturatedAtRPS = n.ID, st.ClientRPS
			}
		}
		if r.BreakingAtS == 0 && st.ErrorRate > breakingError {
			r.BreakingRPS, r.BreakingAtS = st.ClientRPS, t
		}
		passed, failed := s.afterQueues()
		queued, lost = queued+passed*dt, lost+failed*dt
		r.MaxErrorRate = math.Max(r.MaxErrorRate, st.ErrorRate)
		if st.LatencyMs > r.PeakLatencyMs {
			r.PeakLatencyMs = st.LatencyMs
			r.Slowest = &Slowest{AtS: t, RPS: st.ClientRPS, LatencyMs: st.LatencyMs, TimeSpent: s.TimeSpent()}
		}
		r.PeakP99Ms = math.Max(r.PeakP99Ms, st.P99Ms)
		for i := range r.RequestTypes {
			req := &r.RequestTypes[i]
			m := st.Requests[req.ID]
			req.record(m.RequestMetrics)
			if req.Queueable != nil {
				req.Synchronous.record(*m.Synchronous)
				req.Queueable.record(*m.Queueable)
			}
		}
		now := Sample{T: t, RPS: st.ClientRPS, Throughput: st.Throughput, ErrorRate: st.ErrorRate, LatencyMs: st.LatencyMs, P99Ms: st.P99Ms}
		if every == 1 {
			if clock.k%int(math.Round(1/tick)) == 0 || t == p.DurationS || (p.Type == "spike" && (clock.k == 1 || target != lastTarget)) {
				r.Series = append(r.Series, now)
			}
		} else {
			// Minutes can pass between samples of a long test, so show the worst moment of each stretch.
			if worst.T == 0 || now.ErrorRate > worst.ErrorRate || now.ErrorRate == worst.ErrorRate && now.P99Ms >= worst.P99Ms {
				worst = now
			}
			if math.Floor(t/every) > math.Floor(before/every) || t == p.DurationS {
				r.Series, worst = append(r.Series, worst), Sample{}
			}
		}
		lastTarget = target
	}
	r.FinalLatencyMs, r.FinalThroughput = st.LatencyMs, st.Throughput
	if lost > 1e-9*queued {
		r.LostQueued = lost / queued
	}
	for _, n := range g.Nodes {
		if left := st.Nodes[n.ID].Backlog; isBroker(n.Kind) && left >= 1 {
			r.LeftInQueues += left
		}
	}
	return r, nil
}
