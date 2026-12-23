package engine

import "math"

// delay describes how long something takes across requests, in ms: a fixed part everyone
// waits, plus a varying part treated as gamma distributed. Exponential service times are
// the simplest case, and sums of them stay close to it.
type delay struct{ mean, variance, fixed float64 }

// then is the delay of doing one thing after another.
func (d delay) then(next delay) delay {
	return delay{d.mean + next.mean, d.variance + next.variance, d.fixed + next.fixed}
}

// repeated is the total over a random number of tries, given the mean and variance of that number.
func (d delay) repeated(tries, triesVariance float64) delay {
	return delay{d.mean * tries, d.variance*tries + triesVariance*d.mean*d.mean, d.fixed}
}

// quantile returns the delay that is z standard normal deviations into the distribution,
// using the Wilson-Hilferty approximation of the gamma distribution.
func (d delay) quantile(z float64) float64 {
	varying := d.mean - d.fixed
	if varying <= 0 || d.variance <= 0 {
		return d.mean
	}
	h := d.variance / (9 * varying * varying)
	return d.fixed + varying*math.Pow(max(0, 1-h+z*math.Sqrt(h)), 3)
}

// over is the share of requests slower than limit.
func (d delay) over(limit float64) float64 {
	varying, left := d.mean-d.fixed, limit-d.fixed
	switch {
	case left <= 0 || (d.variance <= 0 && d.mean > limit):
		return 1
	case varying <= 0 || d.variance <= 0:
		return 0
	}
	return gammaOver(varying*varying/d.variance, left*varying/d.variance)
}

// gammaOver is the share of a gamma distribution with the given shape and scale 1 above x.
func gammaOver(shape, x float64) float64 {
	h := 1 / (9 * shape)
	return 0.5 * math.Erfc((math.Cbrt(x/shape)-1+h)/math.Sqrt(2*h))
}

// giveUp applies a timeout: it returns the share of requests slower than limit, and the
// delay callers see when they stop waiting at that point.
func (d delay) giveUp(limit float64) (late float64, seen delay) {
	late = d.over(limit)
	if late == 1 {
		return 1, delay{limit, 0, limit}
	}
	varying, left := d.mean-d.fixed, limit-d.fixed
	if varying <= 0 || d.variance <= 0 {
		return late, d
	}
	// Moments of min(delay, limit), from the gamma distribution's partial moments.
	scale := d.variance / varying
	shape := varying / scale
	mean := min(left, varying*(1-gammaOver(shape+1, left/scale))+left*late)
	square := varying*(varying+scale)*(1-gammaOver(shape+2, left/scale)) + left*left*late
	return late, delay{d.fixed + mean, max(0, square-mean*mean), d.fixed}
}

// mixture sums up, as a single delay, what different shares of requests see.
type mixture struct{ weight, mean, square, fixed float64 }

func (m *mixture) add(weight float64, d delay) {
	if weight <= 0 {
		return
	}
	if m.weight == 0 {
		m.fixed = d.fixed
	}
	*m = mixture{m.weight + weight, m.mean + weight*d.mean, m.square + weight*(d.variance+d.mean*d.mean), min(m.fixed, d.fixed)}
}

func (m mixture) delay() delay {
	if m.weight <= 0 {
		return delay{}
	}
	mean := m.mean / m.weight
	return delay{mean, max(0, m.square/m.weight-mean*mean), m.fixed}
}

// stream is a share of the traffic with its own response times.
type stream struct {
	rps   float64
	delay delay
}

func meanDelay(streams []stream) float64 {
	var m mixture
	for _, s := range streams {
		m.add(s.rps, s.delay)
	}
	return m.delay().mean
}

// quantileDelay is the time that all but the slowest share of requests take. It looks at
// each stream's own tail: a few slow requests can decide it, and an average would hide them.
func quantileDelay(streams []stream, slowest, z float64) float64 {
	lo, hi, total := math.Inf(1), 0.0, 0.0
	for _, s := range streams {
		q := s.delay.quantile(z)
		lo, hi, total = min(lo, q), max(hi, q), total+s.rps
	}
	for range 25 {
		if hi-lo < 1e-3 {
			break
		}
		mid := (lo + hi) / 2
		var over float64
		for _, s := range streams {
			over += s.rps * s.delay.over(mid)
		}
		if over > slowest*total {
			lo = mid
		} else {
			hi = mid
		}
	}
	return hi
}

// queue is one replica of a component: requests wait in line for one of its workers.
type queue struct {
	capacity float64 // req/s with every worker busy
	power    float64 // how sharply waiting grows with load; more workers mean later and sharper
	vary     float64 // how irregular arrivals and service are, 1 for random arrivals
}

// newQueue derives the number of workers from Little's law: a replica that serves capacity
// req/s at latencyMs each has that many requests in progress when it is full.
func newQueue(capacity, latencyMs, replicas float64) queue {
	workers := max(1, math.Ceil(capacity*latencyMs/1000-1e-9))
	// Replicas take turns, which evens out the arrivals each of them sees.
	return queue{capacity, math.Sqrt(2 * (workers + 1)), (1 + 1/max(1, replicas)) / 2}
}

// waiting is the average number of requests in line at a steady load (0..1): Sakasegawa's
// approximation of the M/M/c queue, with the Allen-Cunneen correction for variability.
func (q queue) waiting(load float64) float64 {
	return q.vary * math.Pow(load, q.power) / (1 - load)
}

// settle moves load, the steady load that would explain the current line, toward the
// offered load. The line can only grow or shrink as fast as requests arrive and leave,
// so a short burst near full capacity doesn't show the wait that hours of it would.
// This is the pointwise stationary fluid flow approximation, solved for the end of dt.
//
// backlog is the part of the line caused by traffic above capacity, counted separately.
// Behind a backlog workers are seldom idle, and idle moments are what lengthen the rest.
func (q queue) settle(load, offered, backlog, dt float64) float64 {
	offered = min(offered, 1)
	line := q.waiting(load)
	if offered < 1 && math.Abs(q.waiting(offered)-line) < 1e-3 {
		return offered
	}
	// Newton's method on 1/(1-load), which the line is nearly proportional to when busy. It
	// stops once the error is small next to the move: moves can be tiny, and errors add up.
	from := 1 / (1 - load)
	lo, hi := min(load, offered), max(load, offered)
	lo, hi = 1/(1-lo), 1/(1-hi)
	at := from
	for range 40 {
		x := 1 - 1/at
		steep := q.vary * math.Pow(x, q.power)
		grown := steep * at
		total := grown + q.vary + backlog
		free := (offered - x) * (grown + q.vary) / total // workers with nobody in line
		over := grown - line - q.capacity*dt*free
		if over < 0 {
			lo = at
		} else {
			hi = at
		}
		slope := steep * (1 + q.power/max(x, 1e-9)/at)
		slope += q.capacity * dt * ((grown+q.vary)/total/(at*at) - (offered-x)*backlog*slope/(total*total))
		next := at - over/slope
		if !(next > lo && next < hi) { // also when hi is infinite or slope is 0
			next = 2 * at
			if hi < math.Inf(1) {
				next = (lo + hi) / 2
			}
		}
		if math.Abs(next-at) <= 1e-4*math.Abs(next-from) || next == at {
			at = next
			break
		}
		at = next
	}
	return 1 - 1/at
}

// wait is the time in line at a load. A full buffer turns requests away, so nobody in
// line waits longer than limitMs.
func (q queue) wait(load, offered, limitMs float64) delay {
	if limitMs <= 0 {
		return delay{}
	}
	chance := math.Pow(load, q.power-1) // that every worker is busy
	line := 1000 * q.vary / (q.capacity * (1 - load))
	// Mean and mean square of an exponential wait cut off at limitMs.
	mean, square := limitMs/2, limitMs*limitMs/3
	if ratio := limitMs / line; ratio > 1e-3 {
		cut := limitMs / math.Expm1(ratio)
		mean, square = line-cut, 2*line*line-cut*(limitMs+2*line)
	}
	// Waits are exponential once the line has settled. While it is still growing they are
	// closer to a half-normal distribution, which has pi/2 - 1 times the variance.
	settled := min(1, (1-min(offered, 1))/(1-load))
	square = mean*mean + (square-mean*mean)*(settled+(1-settled)*(math.Pi/2-1))
	mean, square = chance*mean, chance*square
	return delay{mean: mean, variance: square - mean*mean}
}
