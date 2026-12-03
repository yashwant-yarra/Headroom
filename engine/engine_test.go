package engine

import (
	"math"
	"testing"
)

func node(id string, k Kind, mod func(*Node)) Node {
	n := Catalog[k]
	n.ID = id
	if mod != nil {
		mod(&n)
	}
	return n
}

func monolith(rps float64, replicas int) Graph {
	return Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = rps }),
			node("app", Server, func(n *Node) { n.Replicas = replicas }), // 300 rps each
			node("db", Database, nil),                                    // 500 rps
		},
		Edges: []Edge{{"u", "app"}, {"app", "db"}},
	}
}

func settle(t *testing.T, g Graph, seconds float64) State {
	t.Helper()
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	var st State
	for i := 0; i < int(seconds/tick); i++ {
		st = s.Step(tick)
	}
	return st
}

func TestUnderCapacityIsHealthy(t *testing.T) {
	st := settle(t, monolith(200, 1), 10)
	if st.ErrorRate != 0 || st.Nodes["app"].Backlog != 0 {
		t.Fatalf("expected healthy, got %+v", st)
	}
	if math.Abs(st.Throughput-200) > 1e-6 {
		t.Fatalf("throughput %v", st.Throughput)
	}
}

func TestSaturationDropsAndReplicasRecover(t *testing.T) {
	over := settle(t, monolith(450, 1), 10)
	if over.Nodes["app"].Util < 1 || over.ErrorRate < 0.3 {
		t.Fatalf("expected app saturated with errors, got util=%v err=%v", over.Nodes["app"].Util, over.ErrorRate)
	}
	fixed := settle(t, monolith(450, 2), 10)
	if fixed.ErrorRate != 0 || fixed.LatencyMs >= over.LatencyMs {
		t.Fatalf("replica should recover: err=%v lat=%v (was %v)", fixed.ErrorRate, fixed.LatencyMs, over.LatencyMs)
	}
}

func TestCacheCutsDatabaseLoad(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 1000 }),
			node("app", Server, func(n *Node) { n.Replicas = 5 }),
			node("cache", Cache, nil), // 80% hits
			node("db", Database, nil),
		},
		Edges: []Edge{{"u", "app"}, {"app", "cache"}, {"cache", "db"}},
	}
	st := settle(t, g, 5)
	if got := st.Nodes["db"].In; math.Abs(got-200) > 1e-6 {
		t.Fatalf("db should see 20%% misses (200 rps), got %v", got)
	}
	g.Edges = []Edge{{"u", "app"}, {"app", "db"}} // remove the cache
	if st := settle(t, g, 5); st.Nodes["db"].Util <= 1 || st.ErrorRate == 0 {
		t.Fatalf("db without cache should saturate, got util=%v", st.Nodes["db"].Util)
	}
}

func TestLoadBalancerSplits(t *testing.T) {
	g := Graph{
		Nodes: []Node{node("u", Client, func(n *Node) { n.RPS = 400 }), node("lb", LoadBalancer, nil), node("a", Server, nil), node("b", Server, nil)},
		Edges: []Edge{{"u", "lb"}, {"lb", "a"}, {"lb", "b"}},
	}
	st := settle(t, g, 2)
	if st.Nodes["a"].In != 200 || st.Nodes["b"].In != 200 {
		t.Fatalf("expected even split, got %v / %v", st.Nodes["a"].In, st.Nodes["b"].In)
	}
}

func TestQueueAbsorbsSpike(t *testing.T) {
	direct := Graph{
		Nodes: []Node{node("u", Client, nil), node("w", Server, nil)},
		Edges: []Edge{{"u", "w"}},
	}
	queued := Graph{
		Nodes: []Node{node("u", Client, nil), node("q", Queue, func(n *Node) { n.Capacity = 300 }), node("w", Server, nil)},
		Edges: []Edge{{"u", "q"}, {"q", "w"}},
	}
	spike := Profile{Type: "spike", StartRPS: 100, PeakRPS: 1000, DurationS: 30}
	rd, err := Run(direct, spike)
	if err != nil {
		t.Fatal(err)
	}
	rq, err := Run(queued, spike)
	if err != nil {
		t.Fatal(err)
	}
	if rd.MaxErrorRate < 0.5 {
		t.Fatalf("direct should shed load in a spike, max err %v", rd.MaxErrorRate)
	}
	if rq.MaxErrorRate != 0 || rq.PeakLatencyMs <= rd.PeakLatencyMs {
		t.Fatalf("queue should trade errors for latency: err=%v lat=%v vs %v", rq.MaxErrorRate, rq.PeakLatencyMs, rd.PeakLatencyMs)
	}
}

func TestRampFindsBreakingPoint(t *testing.T) {
	r, err := Run(monolith(100, 1), Profile{Type: "ramp", StartRPS: 0, PeakRPS: 1000, DurationS: 60})
	if err != nil {
		t.Fatal(err)
	}
	if r.FirstSaturated != "app" {
		t.Fatalf("app (300 rps) should saturate before db (500), got %q", r.FirstSaturated)
	}
	if math.Abs(r.SaturatedAtRPS-300) > 20 {
		t.Fatalf("saturation should be near 300 rps, got %v", r.SaturatedAtRPS)
	}
	if r.BreakingRPS < 300 || r.BreakingRPS > 400 {
		t.Fatalf("errors should start shortly after 300 rps, got %v", r.BreakingRPS)
	}
	if len(r.Series) != 60 {
		t.Fatalf("want 60 samples, got %d", len(r.Series))
	}
}

func TestCDNCutsOriginLoad(t *testing.T) {
	g := Graph{
		Nodes: []Node{node("u", Client, func(n *Node) { n.RPS = 2000 }), node("cdn", CDN, nil), node("app", Server, nil)},
		Edges: []Edge{{"u", "cdn"}, {"cdn", "app"}},
	}
	st := settle(t, g, 5)
	if in := st.Nodes["app"].In; math.Abs(in-200) > 1 { // 10% misses
		t.Fatalf("origin should see 200 rps, got %.1f", in)
	}
	if st.ErrorRate > 0.001 {
		t.Fatalf("no errors expected, got %.3f", st.ErrorRate)
	}
}

func TestRateLimiterRejectsExcessAndProtectsDownstream(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 1500 }),
			node("rl", RateLimiter, nil), // 1000 rps limit
			node("gw", Gateway, nil),
			node("a", Server, func(n *Node) { n.Replicas = 2 }), // 600 each side
			node("b", Server, func(n *Node) { n.Replicas = 2 }),
		},
		Edges: []Edge{{"u", "rl"}, {"rl", "gw"}, {"gw", "a"}, {"gw", "b"}},
	}
	st := settle(t, g, 5)
	if d := st.Nodes["rl"].Dropped; math.Abs(d-500) > 5 {
		t.Fatalf("limiter should reject 500 rps right away, got %.1f", d)
	}
	if st.Nodes["rl"].Backlog > 1 {
		t.Fatalf("limiter should not queue, backlog %.1f", st.Nodes["rl"].Backlog)
	}
	for _, id := range []string{"a", "b"} {
		if n := st.Nodes[id]; math.Abs(n.In-500) > 5 || n.Dropped > 0 {
			t.Fatalf("gateway should split the 1000 allowed rps evenly: %s %+v", id, n)
		}
	}
}

func TestValidateRejectsBadGraphs(t *testing.T) {
	cases := map[string]Graph{
		"cycle":     {Nodes: []Node{node("a", Server, nil), node("b", Server, nil)}, Edges: []Edge{{"a", "b"}, {"b", "a"}}},
		"unknown":   {Nodes: []Node{{ID: "x", Kind: "mainframe", Capacity: 1}}},
		"dangling":  {Nodes: []Node{node("a", Server, nil)}, Edges: []Edge{{"a", "zzz"}}},
		"negative":  {Nodes: []Node{node("a", Server, func(n *Node) { n.Capacity = -1 })}},
		"duplicate": {Nodes: []Node{node("a", Server, nil), node("a", Database, nil)}},
		"hitrate":   {Nodes: []Node{node("c", Cache, func(n *Node) { n.HitRate = 1.5 })}},
		"empty":     {},
	}
	for name, g := range cases {
		if err := g.Validate(); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}
