package engine

import "math"

const (
	shortTest = 600.0  // seconds; tests up to this long use a fixed tick
	longStep  = 60.0   // seconds; the most a long test skips at once
	maxSteps  = 6000   // per test, whatever its length: this bounds what a test can cost
	headStart = 1500   // steps available from the start; the rest build up over the test
	stepAim   = 0.0025 // change per step that a long test aims for
)

// pace picks the moments at which a test is simulated. Short tests use an even tick. Hours of
// traffic would take far too many of those, so long tests take bigger steps while little
// changes, and go back to the tick when something happens.
type pace struct {
	p     Profile
	t, dt float64
	k     int
	last  State
	event bool // whether traffic, a failure or a timer changes course at t
}

// next returns the time of the next step, given the simulation and the state it is in now.
func (c *pace) next(s *Sim, now State) float64 {
	c.k++
	if c.p.DurationS <= shortTest {
		c.t = min(float64(c.k)*tick, c.p.DurationS)
		return c.t
	}
	if moved := change(c.last, now); c.k == 1 || c.event || moved > 0.05 {
		c.dt = tick
	} else {
		c.dt = min(longStep, max(tick, c.dt*min(2, max(0.25, stepAim/max(moved, 1e-9)))))
	}
	c.last = now
	stop := max(tick, min(c.p.nextTurn(c.t)-c.t, s.nextTimer()))
	c.event = c.dt >= stop
	c.dt = min(c.dt, stop)
	if float64(c.k) > headStart+(maxSteps-headStart)*c.t/c.p.DurationS {
		c.dt = longStep // out of steps to spend on detail for now
	}
	if c.t += c.dt; c.t > c.p.DurationS-1e-9 {
		c.t = c.p.DurationS
	}
	return c.t
}

// change is how far the design moved between two states: 0 for not at all, about 1 for a lot.
func change(a, b State) float64 {
	most := math.Abs(a.ErrorRate - b.ErrorRate)
	for id, n := range b.Nodes {
		was := a.Nodes[id]
		if n.Replicas != was.Replicas || n.BreakerOpen != was.BreakerOpen || n.Degraded != was.Degraded {
			return 1
		}
		most = max(most, math.Abs(n.Util-was.Util), math.Abs(n.LatencyMs-was.LatencyMs)/(1+max(n.LatencyMs, was.LatencyMs)))
	}
	return most
}

// nextTurn is the next time after t at which traffic changes course or a failure starts or ends.
func (p Profile) nextTurn(t float64) float64 {
	next := math.Inf(1)
	consider := func(at float64) {
		if at > t+1e-9 {
			next = min(next, at)
		}
	}
	if p.Type == "spike" {
		consider(p.DurationS * spikeFrom)
		consider(p.DurationS * spikeTo)
	}
	if p.Type == "custom" {
		consider(p.Points[p.after(t)][0])
	}
	for _, o := range p.Outages {
		consider(o.AtS)
		consider(o.AtS + o.ForS)
	}
	return next
}

// nextTimer is how many seconds are left until autoscaling acts or a circuit breaker closes.
func (s *Sim) nextTimer() float64 {
	next := math.Inf(1)
	for i, n := range s.g.Nodes {
		if s.breakerLeft[i] > 0 {
			next = min(next, s.breakerLeft[i])
		}
		if n.MaxReplicas <= baseReplicas(n) {
			continue
		}
		if s.overFor[i] > 0 && s.replicas[i] < float64(n.MaxReplicas) {
			next = min(next, n.scaleDelay()-s.overFor[i])
		}
		if s.underFor[i] > 0 && s.replicas[i] > float64(baseReplicas(n)) {
			next = min(next, n.scaleDelay()-s.underFor[i])
		}
	}
	return next
}
