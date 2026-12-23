package engine

import (
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"testing"
)

// These tests judge the engine's formulas against a simulation that follows every request:
// random arrivals, workers that take one request at a time, and exponential service times.

type request struct {
	start, at float64 // seconds: when it was sent, and when it reaches the next component
	spent     float64 // ms so far
	dropped   bool
}

// replay sends requests with the given start times through g, which must have one client.
func replay(g Graph, starts []float64, r *rand.Rand) []request {
	all := make([]request, len(starts))
	for i, t := range starts {
		all[i] = request{start: t, at: t}
	}
	order, _ := topoOrder(g)
	arrivals := make(map[string][]int)
	left := make([]float64, len(all)) // when each request left the component it is at
	for _, ni := range order {
		n := g.Nodes[ni]
		var outs []Edge
		for _, e := range g.Edges {
			if e.From == n.ID {
				outs = append(outs, e)
			}
		}
		here := arrivals[n.ID]
		if n.Kind == Client {
			for i := range all {
				here = append(here, i)
			}
		} else {
			slices.SortStableFunc(here, func(a, b int) int {
				if all[a].at < all[b].at {
					return -1
				}
				return 1
			})
			serve(n, all, here, r)
		}
		for _, i := range here {
			left[i] = all[i].at
		}
		turn := 0
		for _, i := range here {
			if all[i].dropped || (caches(n.Kind) && r.Float64() < n.HitRate) {
				continue
			}
			to := outs
			if splits(n.Kind) && len(outs) > 0 {
				to, turn = outs[turn%len(outs):turn%len(outs)+1], turn+1
			}
			for _, e := range to {
				all[i].at = left[i] + e.LatencyMs/1000
				all[i].spent += e.LatencyMs
				arrivals[e.To] = append(arrivals[e.To], i)
			}
		}
	}
	return all
}

// serve runs requests, in order of arrival, through a component's replicas in turn.
func serve(n Node, all []request, here []int, r *rand.Rand) {
	replicas := baseReplicas(n)
	workers := int(math.Max(1, math.Ceil(n.Capacity*n.LatencyMs/1000-1e-9)))
	buffer := n.MaxBacklog / float64(replicas)
	if buffer <= 0 {
		buffer = n.Capacity
	}
	free := make([][]float64, replicas) // when each worker is next free
	line := make([][]float64, replicas) // start times of recent requests, to count those waiting
	for i := range free {
		free[i] = make([]float64, workers)
	}
	for k, i := range here {
		w := k % replicas
		at := all[i].at
		for len(line[w]) > 0 && line[w][0] <= at {
			line[w] = line[w][1:]
		}
		if float64(len(line[w])) >= buffer {
			all[i].dropped = true
			continue
		}
		next := 0
		for j, t := range free[w] {
			if t < free[w][next] {
				next = j
			}
		}
		begin := max(at, free[w][next])
		if begin > at {
			line[w] = append(line[w], begin)
		}
		end := begin + r.ExpFloat64()*float64(workers)/n.Capacity
		free[w][next] = end
		all[i].spent += (end - at) * 1000
		all[i].at = end
	}
}

func steadyStarts(rps float64, count int, r *rand.Rand) []float64 {
	starts := make([]float64, count)
	t := 0.0
	for i := range starts {
		t += r.ExpFloat64() / rps
		starts[i] = t
	}
	return starts
}

// measured returns the mean, p95 and p99 of the time requests took.
func measured(all []request) (mean, p95, p99 float64) {
	var ms []float64
	for _, q := range all {
		if !q.dropped {
			ms = append(ms, q.spent)
			mean += q.spent
		}
	}
	slices.Sort(ms)
	return mean / float64(len(ms)), ms[len(ms)*95/100], ms[len(ms)*99/100]
}

func accuracyDesigns() map[string]Graph {
	server := func(id string, replicas int) Node {
		return node(id, Server, func(n *Node) { n.Replicas = replicas })
	}
	db := func(replicas int) Node {
		return node("db", Database, func(n *Node) { n.Replicas, n.LatencyMs = replicas, 16 }) // 8 workers each
	}
	users := node("u", Client, func(n *Node) { n.RPS = 1 })
	return map[string]Graph{
		"one server":  {Nodes: []Node{users, server("app", 1)}, Edges: []Edge{{From: "u", To: "app"}}},
		"ten servers": {Nodes: []Node{users, server("app", 10)}, Edges: []Edge{{From: "u", To: "app"}}},
		"one worker": {Nodes: []Node{users, node("ext", External, func(n *Node) { n.Capacity, n.LatencyMs = 50, 20 })},
			Edges: []Edge{{From: "u", To: "ext"}}},
		"four single workers": {Nodes: []Node{users, node("ext", External, func(n *Node) { n.Capacity, n.LatencyMs, n.Replicas = 50, 20, 4 })},
			Edges: []Edge{{From: "u", To: "ext"}}},
		"app and database": {Nodes: []Node{users, server("app", 3), db(2)}, Edges: []Edge{{From: "u", To: "app"}, {From: "app", To: "db"}}},
		"balanced, cached": {Nodes: []Node{users, node("lb", LoadBalancer, nil), server("a", 2), server("b", 2), node("cache", Cache, nil), db(1)},
			Edges: []Edge{{From: "u", To: "lb"}, {From: "lb", To: "a"}, {From: "lb", To: "b"}, {From: "a", To: "cache"}, {From: "b", To: "cache"}, {From: "cache", To: "db"}}},
		"distant region": {Nodes: []Node{users, server("app", 2), db(2)}, Edges: []Edge{{From: "u", To: "app"}, {From: "app", To: "db", LatencyMs: 80}}},
	}
}

// near fails unless got is within share of want.
func near(t *testing.T, what string, got, want, share float64) {
	t.Helper()
	if math.Abs(got-want) > share*want {
		t.Errorf("%s: engine says %.1f, following every request gives %.1f", what, got, want)
	}
}

// fullLoad is the traffic at which g's busiest component reaches 100%.
func fullLoad(t *testing.T, g Graph) float64 {
	t.Helper()
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	s.SetTotalRPS(1)
	busiest := 0.0
	for _, n := range s.Step(tick).Nodes {
		busiest = max(busiest, n.Util)
	}
	return 1 / busiest
}

func steady(t *testing.T, g Graph, rps float64) State {
	t.Helper()
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	s.SetTotalRPS(rps)
	var st State
	for range 3000 {
		st = s.Step(tick)
	}
	return st
}

func TestSteadyLatencyMatchesReplay(t *testing.T) {
	for name, g := range accuracyDesigns() {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := rand.New(rand.NewPCG(1, 2))
			full := fullLoad(t, g)
			for _, load := range []float64{0.3, 0.7, 0.9} {
				st := steady(t, g, load*full)
				mean, p95, p99 := measured(replay(g, steadyStarts(load*full, 150_000, r), r))
				at := fmt.Sprintf("%.0f%% busy, ", load*100)
				near(t, at+"mean", st.LatencyMs, mean, 0.2)
				near(t, at+"p95", st.P95Ms, p95, 0.2)
				near(t, at+"p99", st.P99Ms, p99, 0.2)
			}
		})
	}
}

func TestRampLatencyMatchesReplay(t *testing.T) {
	const seconds = 20
	g := accuracyDesigns()["one server"]
	for _, peak := range []float64{0.9, 1, 1.3} { // of capacity
		t.Run(fmt.Sprint(peak), func(t *testing.T) {
			t.Parallel()
			r := rand.New(rand.NewPCG(1, 2))
			rps := peak * fullLoad(t, g)
			var last []request // sent in the final second, over many runs
			for range 300 {
				var starts []float64
				for sent := r.ExpFloat64(); ; sent += r.ExpFloat64() {
					at := math.Sqrt(2 * sent * seconds / rps) // when a ramp has sent this many
					if at > seconds {
						break
					}
					starts = append(starts, at)
				}
				for _, q := range replay(g, starts, r) {
					if q.start > seconds-1 {
						last = append(last, q)
					}
				}
			}
			s, _ := New(g)
			var mean, p99 float64
			for k := 1; k <= seconds*10; k++ {
				s.SetTotalRPS(rps * float64(k) * tick / seconds)
				if st := s.Step(tick); k > seconds*10-10 {
					mean, p99 = mean+st.LatencyMs/10, p99+st.P99Ms/10
				}
			}
			wantMean, _, wantP99 := measured(last)
			near(t, "mean", mean, wantMean, 0.35)
			near(t, "p99", p99, wantP99, 0.45)
		})
	}
}

func TestTimeoutsMatchReplay(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	g := accuracyDesigns()["app and database"]
	rps := 0.85 * fullLoad(t, g)
	all := replay(g, steadyStarts(rps, 150_000, r), r)
	for _, limit := range []float64{30, 60, 100, 200} {
		var late, seen float64
		for _, q := range all {
			if q.spent > limit {
				late++
			}
			seen += min(q.spent, limit)
		}
		late, seen = late/float64(len(all)), seen/float64(len(all))
		g.Nodes[1].TimeoutMs = limit
		st := steady(t, g, rps)
		if math.Abs(st.ErrorRate-late) > 0.05 {
			t.Errorf("%v ms timeout: engine fails %.3f of requests, following every request gives %.3f", limit, st.ErrorRate, late)
		}
		near(t, fmt.Sprintf("mean with a %v ms timeout", limit), st.LatencyMs, seen, 0.1)
	}
}

func TestReplicasShareTheQueue(t *testing.T) {
	one, ten := steady(t, monolith(270, 1), 270), steady(t, monolith(2700, 10), 270)
	if ten.LatencyMs >= one.LatencyMs {
		t.Fatalf("ten servers should be faster than one at the same traffic: %v vs %v", ten.LatencyMs, one.LatencyMs)
	}
}

func TestTailCoversRareSlowRequestTypes(t *testing.T) {
	g := Graph{
		Nodes: []Node{node("u", Client, nil), node("api", Gateway, nil), node("fast", Cache, func(n *Node) { n.HitRate = 1 }), node("slow", External, nil)},
		Edges: []Edge{{From: "u", To: "api"}, {From: "api", To: "fast"}, {From: "api", To: "slow"}},
		RequestTypes: []RequestType{
			{ID: "fast", Weight: 95, Routes: []Edge{{From: "api", To: "fast"}}},
			{ID: "slow", Weight: 5, Routes: []Edge{{From: "api", To: "slow"}}},
		},
	}
	// 1 in 20 requests takes 250 ms on average, so 1 in 100 takes over 250*ln(5) = 402 ms.
	near(t, "p99", steady(t, g, 200).P99Ms, 402, 0.25)
}
