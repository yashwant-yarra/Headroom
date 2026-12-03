package engine

import (
	"fmt"
	"math"
)

type Profile struct {
	Type      string  `json:"type"` // ramp | spike | soak
	StartRPS  float64 `json:"startRps"`
	PeakRPS   float64 `json:"peakRps"`
	DurationS float64 `json:"durationS"`
}

type Sample struct {
	T          float64 `json:"t"`
	RPS        float64 `json:"rps"`
	Throughput float64 `json:"throughput"`
	ErrorRate  float64 `json:"errorRate"`
	LatencyMs  float64 `json:"latencyMs"`
}

type Report struct {
	Profile         Profile            `json:"profile"`
	Series          []Sample           `json:"series"` // one per second
	PeakUtil        map[string]float64 `json:"peakUtil"`
	FirstSaturated  string             `json:"firstSaturated,omitempty"` // node that hit 100% first
	SaturatedAtRPS  float64            `json:"saturatedAtRps,omitempty"`
	BreakingRPS     float64            `json:"breakingRps,omitempty"` // client RPS when errors first passed 1%
	MaxErrorRate    float64            `json:"maxErrorRate"`
	PeakLatencyMs   float64            `json:"peakLatencyMs"`
	FinalLatencyMs  float64            `json:"finalLatencyMs"`
	FinalThroughput float64            `json:"finalThroughput"`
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
	if p.DurationS < 1 || p.DurationS > 600 {
		return fmt.Errorf("duration must be 1..600s")
	}
	for _, v := range []float64{p.StartRPS, p.PeakRPS} {
		if math.IsNaN(v) || v < 0 || v > 1e6 {
			return fmt.Errorf("rps must be 0..1e6")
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
	r := Report{Profile: p, PeakUtil: map[string]float64{}}
	steps := int(math.Round(p.DurationS / tick))
	var st State
	for k := 1; k <= steps; k++ {
		s.SetTotalRPS(p.target(float64(k) * tick))
		st = s.Step(tick)
		for _, n := range g.Nodes {
			u := st.Nodes[n.ID].Util
			r.PeakUtil[n.ID] = math.Max(r.PeakUtil[n.ID], u)
			if r.FirstSaturated == "" && n.Kind != Client && u >= 1 {
				r.FirstSaturated, r.SaturatedAtRPS = n.ID, st.ClientRPS
			}
		}
		if r.BreakingRPS == 0 && st.ErrorRate > breakingError {
			r.BreakingRPS = st.ClientRPS
		}
		r.MaxErrorRate = math.Max(r.MaxErrorRate, st.ErrorRate)
		r.PeakLatencyMs = math.Max(r.PeakLatencyMs, st.LatencyMs)
		if k%int(math.Round(1/tick)) == 0 {
			r.Series = append(r.Series, Sample{T: st.T, RPS: st.ClientRPS, Throughput: st.Throughput, ErrorRate: st.ErrorRate, LatencyMs: st.LatencyMs})
		}
	}
	r.FinalLatencyMs, r.FinalThroughput = st.LatencyMs, st.Throughput
	return r, nil
}
