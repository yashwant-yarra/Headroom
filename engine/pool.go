package engine

import "math"

// pool is a number of identical shards of a component. Only a database with one busier shard
// has two of them: that shard, and the others. Everything else is one pool of one shard.
type pool struct {
	shards float64
	size   float64 // part of the component's shards
	share  float64 // part of the component's requests that belong here
	lanes  [maxLanes]poolLane

	load     float64 // steady load that would explain the current line of waiting requests
	util     float64 // offered load over capacity
	own      delay   // time requests spend here, dependencies aside
	attempts float64 // tries per request this step (1 without retries)
	failed   float64 // share of attempts that failed in the last step; drives retries
}

// poolLane is one type of request in a pool. Each type keeps its own part of the backlog, so
// requests keep their routes after passing through a buffer.
type poolLane struct {
	backlog                        float64
	in, served, servedNow, dropped float64
	shed                           float64 // rps refused by an open circuit breaker before serving
	fail                           float64 // share of attempts that failed
	took                           float64 // ms until the caller has its answer, dependencies and retries included
}

func newPools(n Node) []pool {
	shards := 1.0
	if n.Kind == Database {
		shards = float64(max(1, n.Shards))
	}
	if n.HotShare <= 1/shards {
		return []pool{{shards: shards, size: 1, share: 1}}
	}
	return []pool{
		{shards: 1, size: 1 / shards, share: n.HotShare},
		{shards: shards - 1, size: 1 - 1/shards, share: 1 - n.HotShare},
	}
}

func isBroker(k Kind) bool { return k == Queue || k == PubSub }

// serve lets a pool work on its part of what arrives at node i for dt seconds, and adds it to
// the node's state.
func (s *Sim) serve(i int, pool *pool, arriving *[maxLanes]float64, open bool, dt float64, ns *NodeState) {
	n, latency := s.g.Nodes[i], s.latency(i)
	// Callers retry the share that failed last tick: 1 + p + ... + p^R tries each.
	// An open breaker fails calls fast instead, so nothing is retried.
	pool.attempts = 1
	if n.Kind != Client && !open {
		for k, p := 1, pool.failed; k <= n.Retries; k++ {
			pool.attempts += math.Pow(p, float64(k))
		}
	}
	var offered, queued, reads, shed float64
	for j, lane := range s.lanes {
		l := &pool.lanes[j]
		*l = poolLane{backlog: l.backlog, in: arriving[j] * pool.share * pool.attempts}
		if open {
			l.shed = l.in * (1 - breakerProbe)
			l.in -= l.shed
			shed += l.shed
		}
		offered += l.in
		queued += l.backlog
		if !lane.write {
			reads += l.in
		}
	}

	mu := s.capacity(i) * pool.shards
	if n.Kind == Database && n.ReadReplicas > 0 {
		// shortcut: read replicas add capacity for reads only, overflow reads use the
		// primary, and there is no replication lag. Model separate pools if lag matters.
		mu += min(reads, pool.shards*n.Capacity*float64(n.ReadReplicas)*(1-s.degraded[i])/s.slower[i])
	}
	maxBacklog := n.MaxBacklog * pool.size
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
		served, backlog, dropped = pool.serveBroker(len(s.lanes), dt, offered, queued, mu, maxBacklog)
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
				l := &pool.lanes[j]
				fraction := (l.in + l.backlog/dt) / available
				l.served, l.dropped = served*fraction, dropped*fraction
				l.servedNow = l.served
				l.backlog = backlog * fraction
			}
		}
	}

	switch {
	case n.Kind == Client:
	case mu <= 0: // down: anything arriving waits for good
		pool.load, pool.util, held.count = 0, 0, 0
		pool.own = delay{mean: n.LatencyMs * downSlowdown}
		if offered > 0 {
			pool.util = 1
		}
	default:
		pool.util = offered / mu
		each := n.Capacity * (1 - s.degraded[i]) / s.slower[i]
		replicas := full / each / pool.shards
		q := newQueue(each, latency, replicas)
		if n.Kind == Server {
			held.hold(served, latency, dt)
		}
		if limit := s.slotLimit(i); limit > 0 && held.count/limit > offered/full {
			// Requests line up for a free slot instead of a free worker.
			pool.util = max(pool.util, held.count/limit)
			ns.LimitRPS = offered / pool.util
			q = newQueue(limit/held.seconds(latency)/replicas, held.seconds(latency)*1000, replicas)
		}
		pool.load = q.settle(pool.load, pool.util, backlog/(replicas*pool.shards), dt)
		room := max(0, maxBacklog-backlog) / mu * 1000
		overflow := backlog / mu * 1000
		pool.own = delay{latency, latency * latency, 0}.
			then(q.wait(pool.load, pool.util, room)).then(delay{mean: overflow, fixed: overflow})
	}

	for j := range s.lanes {
		f, l := &s.flows[i][j], pool.lanes[j]
		f.in += l.in
		f.served += l.served
	}
	ns.In += offered + shed
	ns.Out += served
	ns.Util = pool.util
	ns.Backlog += backlog
	ns.Dropped += dropped + shed
	ns.LatencyMs += pool.share * pool.own.mean
	ns.Retried += offered * (1 - 1/pool.attempts)
}

// serveBroker drains already accepted messages first, then uses the remaining
// drain capacity and free buffer for arrivals. Overflow rejects only arrivals.
func (p *pool) serveBroker(lanes int, dt, offered, queued, capacity, limit float64) (served, backlog, dropped float64) {
	drained := min(capacity, queued/dt)
	newServed := min(offered, max(0, capacity-drained))
	oldWaiting := max(0, queued-drained*dt)
	newWaiting := (offered - newServed) * dt
	enqueued := min(newWaiting, max(0, limit-oldWaiting))
	dropped = (newWaiting - enqueued) / dt
	for j := range lanes {
		l := &p.lanes[j]
		var oldShare, newShare float64
		if queued > 0 {
			oldShare = l.backlog / queued
		}
		if offered > 0 {
			newShare = l.in / offered
		}
		l.servedNow = newServed * newShare
		l.served = drained*oldShare + l.servedNow
		l.dropped = dropped * newShare
		l.backlog = oldWaiting*oldShare + enqueued*newShare
	}
	return drained + newServed, oldWaiting + enqueued, dropped
}

// outcome is what callers of node n see for one lane of this pool, given its dependencies: how
// long they take (down), how long callers wait on them (below), and the shares of requests they
// answer (done) and don't reject (kept).
func (p *pool) outcome(j int, n Node, down delay, below, done, kept float64) (path delay, held, completed, undropped float64) {
	l := &p.lanes[j]
	if l.in > 0 {
		// Estimate the outcomes of the current tick. Requests still queued
		// count as neither completed nor dropped.
		servedFraction := min(l.servedNow/l.in, 1)
		done *= servedFraction
		kept = max(0, 1-l.dropped/l.in-servedFraction*(1-kept))
	}
	path = p.own.then(down)
	held = p.own.mean + below
	if n.TimeoutMs > 0 {
		var late float64
		late, path = path.giveUp(n.TimeoutMs)
		held = min(held, path.mean)
		done *= 1 - late
		kept *= 1 - late
	}
	if l.in > 0 { // refused calls come straight back
		held *= (l.in - l.dropped) / (l.in + l.shed)
	}
	l.fail = 1 - kept // per attempt, among calls the breaker let through
	if l.shed > 0 {
		// Calls refused by an open breaker fail at once.
		let := l.in / (l.in + l.shed)
		done, kept = done*let, kept*let
	}
	if n.Retries > 0 && l.shed == 0 {
		// Retries recover all but p^(R+1) of the failures and add tries to the path.
		// Callers don't retry while the breaker is open, so refused calls stay failed.
		recovered := (1 - kept) - math.Pow(1-kept, float64(n.Retries+1))
		done, kept = min(1, done+recovered), min(1, kept+recovered)
		square, again := 0.0, 1.0
		for k := range n.Retries + 1 {
			square += float64(2*k+1) * again
			again *= p.failed
		}
		path = path.repeated(p.attempts, max(0, square-p.attempts*p.attempts))
		held *= p.attempts
	}
	return path, held, done, kept
}
