package engine

import (
	"errors"
	"fmt"
	"math"
	"slices"
)

type Profile struct {
	Type      string  `json:"type"` // ramp | spike | soak
	StartRPS  float64 `json:"startRps"`
	PeakRPS   float64 `json:"peakRps"`
	DurationS float64 `json:"durationS"`
	Outage    *Outage `json:"outage,omitempty"` // take one component down for part of the test
}

type Outage struct {
	Node string  `json:"node"`
	AtS  float64 `json:"atS"`
	ForS float64 `json:"forS"`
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
	Series          []Sample           `json:"series"` // one per second, at spike transitions and at the end
	PeakUtil        map[string]float64 `json:"peakUtil"`
	FirstSaturated  string             `json:"firstSaturated,omitempty"` // node that hit 100% first
	SaturatedAtRPS  float64            `json:"saturatedAtRps,omitempty"`
	BreakingRPS     float64            `json:"breakingRps,omitempty"` // client RPS when errors first passed 1%
	BreakingAtS     float64            `json:"breakingAtS,omitempty"`
	MaxErrorRate    float64            `json:"maxErrorRate"`
	PeakLatencyMs   float64            `json:"peakLatencyMs"`
	PeakP99Ms       float64            `json:"peakP99Ms"`
	PeakReplicas    map[string]float64 `json:"peakReplicas,omitempty"` // autoscaled components only
	AtLimit         []string           `json:"atLimit,omitempty"`      // servers that held as many requests at once as they can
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
	case "ramp", "spike", "soak":
	default:
		return fmt.Errorf("unknown profile type %q", p.Type)
	}
	if math.IsNaN(p.DurationS) || p.DurationS < 1 || p.DurationS > 600 {
		return fmt.Errorf("duration must be 1..600s")
	}
	for _, v := range []float64{p.StartRPS, p.PeakRPS} {
		if math.IsNaN(v) || v < 0 || v > 1e6 {
			return fmt.Errorf("rps must be 0..1e6")
		}
	}
	if o := p.Outage; o != nil && (math.IsNaN(o.AtS) || math.IsNaN(o.ForS) || o.AtS < 0 || o.ForS <= 0 || o.AtS >= p.DurationS) {
		return fmt.Errorf("outage must start within the test and last more than 0s")
	}
	return nil
}

// target is the total client RPS at time t.
func (p Profile) target(t float64) float64 {
	switch p.Type {
	case "ramp":
		return p.StartRPS + (p.PeakRPS-p.StartRPS)*t/p.DurationS
	case "spike":
		if t >= p.DurationS*0.3 && t < p.DurationS*0.5 {
			return p.PeakRPS
		}
		return p.StartRPS
	default:
		return p.PeakRPS
	}
}

// Run drives the graph through a traffic profile and summarizes what broke.
func Run(g Graph, p Profile) (Report, error) {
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
	outage := -1
	if p.Outage != nil {
		outage = slices.IndexFunc(g.Nodes, func(n Node) bool { return n.ID == p.Outage.Node })
		if outage < 0 || g.Nodes[outage].Kind == Client {
			return Report{}, fmt.Errorf("outage node %q is not a component in the graph", p.Outage.Node)
		}
	}
	r := Report{Profile: p, PeakUtil: map[string]float64{}}
	for i, req := range g.RequestTypes {
		summary := RequestReport{ID: req.ID, Label: req.Label, Share: s.lanes[i].share, QueueableShare: req.QueueableShare}
		if j := s.asyncLane[i]; j >= 0 {
			summary.Share += s.lanes[j].share
			summary.Synchronous, summary.Queueable = &RequestSummary{}, &RequestSummary{}
		}
		r.RequestTypes = append(r.RequestTypes, summary)
	}
	steps := int(math.Ceil(p.DurationS / tick))
	var st State
	lastTarget := p.target(0)
	for k := 1; k <= steps; k++ {
		t := min(float64(k)*tick, p.DurationS)
		dt := t - float64(k-1)*tick
		if dt <= 0 {
			break
		}
		target := p.target(t)
		s.SetTotalRPS(target)
		if outage >= 0 {
			o := p.Outage
			if t > o.AtS && t <= o.AtS+o.ForS {
				s.SetDegraded(o.Node, 1)
			} else {
				s.SetDegraded(o.Node, g.Nodes[outage].Degraded)
			}
		}
		st = s.Step(dt)
		for _, n := range g.Nodes {
			u := st.Nodes[n.ID].Util
			r.PeakUtil[n.ID] = math.Max(r.PeakUtil[n.ID], u)
			if n.MaxReplicas > baseReplicas(n) {
				if r.PeakReplicas == nil {
					r.PeakReplicas = map[string]float64{}
				}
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
		r.MaxErrorRate = math.Max(r.MaxErrorRate, st.ErrorRate)
		r.PeakLatencyMs = math.Max(r.PeakLatencyMs, st.LatencyMs)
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
		if k%int(math.Round(1/tick)) == 0 || t == p.DurationS || (p.Type == "spike" && (k == 1 || target != lastTarget)) {
			r.Series = append(r.Series, Sample{T: t, RPS: st.ClientRPS, Throughput: st.Throughput, ErrorRate: st.ErrorRate, LatencyMs: st.LatencyMs, P99Ms: st.P99Ms})
		}
		lastTarget = target
	}
	r.FinalLatencyMs, r.FinalThroughput = st.LatencyMs, st.Throughput
	return r, nil
}
