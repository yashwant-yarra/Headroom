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
		n := s.g.Nodes[i]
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
			outs, each := s.liveOuts(i, lane.routes[i]), 1-s.answers(i, lane)
			if splits(n.Kind) && len(outs) > 0 {
				each /= float64(len(outs))
			}
			var down, on float64 // ms on dependencies, and how often a request gets there
			for _, ei := range outs {
				down += each * (s.flows[s.edgeTo[ei]][j].path.mean + s.edgeLat[ei])
			}
			for _, pool := range s.pools[i] {
				own := pool.own.mean
				if own+down == 0 {
					continue
				}
				// More than once with retries, less with a timeout.
				times := calls * pool.share * pool.lanes[j].took / (own + down)
				work := min(s.latency(i), own)
				here.WorkMs += times * work
				here.WaitMs += times * (own - work)
				on += times
			}
			for _, ei := range outs {
				reached[s.edgeTo[ei]][j] += on * each
				out.NetworkMs += on * each * s.edgeLat[ei]
			}
		}
		if here != (NodeTime{}) {
			out.Nodes[n.ID] = here
		}
	}
	return out
}
