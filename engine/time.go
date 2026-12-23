package engine

// TimeSpent says where the average response time goes. The parts add up to it.
type TimeSpent struct {
	Nodes     map[string]NodeTime `json:"nodes"`
	NetworkMs float64             `json:"networkMs,omitempty"`
}

type NodeTime struct {
	WorkMs float64 `json:"workMs"`
	WaitMs float64 `json:"waitMs,omitempty"` // in line for a free worker, or for a component that is down
}

// Slowest is the moment of a test with the longest average response time.
type Slowest struct {
	AtS       float64 `json:"atS"`
	RPS       float64 `json:"rps"`
	LatencyMs float64 `json:"latencyMs"`
	TimeSpent
}

// TimeSpent splits the response time of the last step. It walks down from the clients along the
// routes measurePath walked up, so each component counts as often as requests reach it: a cache's
// database only for misses, and a retried call once per try. A timeout shortens what is behind it
// in proportion.
func (s *Sim) TimeSpent() TimeSpent {
	out := TimeSpent{Nodes: map[string]NodeTime{}}
	reached := make([][maxLanes]float64, len(s.g.Nodes)) // calls per client request
	var total float64
	for i, n := range s.g.Nodes {
		if n.Kind == Client {
			for j := range s.lanes {
				total += s.flows[i][j].in
			}
		}
	}
	if total == 0 {
		return out
	}
	for _, i := range s.order {
		n, own := s.g.Nodes[i], s.delays[i].mean
		work := min(s.latency(i), own)
		var here NodeTime
		for j, lane := range s.lanes {
			f := &s.flows[i][j]
			calls := reached[i][j]
			if n.Kind == Client {
				calls = f.in / total
			}
			if calls == 0 {
				continue
			}
			if lane.queueable && isBroker(n.Kind) { // answers without waiting for what is behind it
				here.WorkMs += calls * f.path.mean
				continue
			}
			outs, each := s.liveOuts(i, lane.routes[i]), 1.0
			if splits(n.Kind) && len(outs) > 0 {
				each = 1 / float64(len(outs))
			}
			if caches(n.Kind) {
				each = 1 - s.hitRate(i)
			}
			full := own
			for _, ei := range outs {
				full += each * (s.flows[s.edgeTo[ei]][j].path.mean + s.edgeLat[ei])
			}
			if full == 0 {
				continue
			}
			calls *= f.path.mean / full // more with retries, less with a timeout
			here.WorkMs += calls * work
			here.WaitMs += calls * (own - work)
			for _, ei := range outs {
				reached[s.edgeTo[ei]][j] += calls * each
				out.NetworkMs += calls * each * s.edgeLat[ei]
			}
		}
		if here != (NodeTime{}) {
			out.Nodes[n.ID] = here
		}
	}
	return out
}
