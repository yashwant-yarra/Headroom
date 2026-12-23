package engine

import (
	"math"
	"slices"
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
		Edges: []Edge{{From: "u", To: "app"}, {From: "app", To: "db"}},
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
		Edges: []Edge{{From: "u", To: "app"}, {From: "app", To: "cache"}, {From: "cache", To: "db"}},
	}
	st := settle(t, g, 5)
	if got := st.Nodes["db"].In; math.Abs(got-200) > 1e-6 {
		t.Fatalf("db should see 20%% misses (200 rps), got %v", got)
	}
	g.Edges = []Edge{{From: "u", To: "app"}, {From: "app", To: "db"}} // remove the cache
	if st := settle(t, g, 5); st.Nodes["db"].Util <= 1 || st.ErrorRate == 0 {
		t.Fatalf("db without cache should saturate, got util=%v", st.Nodes["db"].Util)
	}
}

func TestLoadBalancerSplits(t *testing.T) {
	g := Graph{
		Nodes: []Node{node("u", Client, func(n *Node) { n.RPS = 400 }), node("lb", LoadBalancer, nil), node("a", Server, nil), node("b", Server, nil)},
		Edges: []Edge{{From: "u", To: "lb"}, {From: "lb", To: "a"}, {From: "lb", To: "b"}},
	}
	st := settle(t, g, 2)
	if st.Nodes["a"].In != 200 || st.Nodes["b"].In != 200 {
		t.Fatalf("expected even split, got %v / %v", st.Nodes["a"].In, st.Nodes["b"].In)
	}
}

func TestQueueAbsorbsSpike(t *testing.T) {
	direct := Graph{
		Nodes: []Node{node("u", Client, nil), node("w", Server, nil)},
		Edges: []Edge{{From: "u", To: "w"}},
	}
	queued := Graph{
		Nodes: []Node{node("u", Client, nil), node("q", Queue, func(n *Node) { n.Capacity = 300 }), node("w", Server, nil)},
		Edges: []Edge{{From: "u", To: "q"}, {From: "q", To: "w"}},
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
		Edges: []Edge{{From: "u", To: "cdn"}, {From: "cdn", To: "app"}},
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
		Edges: []Edge{{From: "u", To: "rl"}, {From: "rl", To: "gw"}, {From: "gw", To: "a"}, {From: "gw", To: "b"}},
	}
	st := settle(t, g, tick)
	if d := st.Nodes["rl"].Dropped; math.Abs(d-500) > 5 {
		t.Fatalf("limiter should reject 500 rps right away, got %.1f", d)
	}
	if st.Nodes["rl"].Backlog != 0 {
		t.Fatalf("limiter should not queue, backlog %.1f", st.Nodes["rl"].Backlog)
	}
	for _, id := range []string{"a", "b"} {
		if n := st.Nodes[id]; math.Abs(n.In-500) > 5 || n.Dropped > 0 {
			t.Fatalf("gateway should split the 1000 allowed rps evenly: %s %+v", id, n)
		}
	}
}

func TestBufferedRequestsAreNotCountedAsServed(t *testing.T) {
	st := settle(t, monolith(450, 1), tick)
	if st.Throughput != 300 || st.ErrorRate != 0 || st.Nodes["app"].Backlog == 0 {
		t.Fatalf("expected 300 served, 150 waiting per second and no failures, got %+v", st)
	}
}

func TestFanOutCountsRequestOutcome(t *testing.T) {
	limiter := func(n *Node) { n.Capacity = 100 }
	g := Graph{
		Nodes: []Node{node("u", Client, nil), node("app", Server, nil), node("a", RateLimiter, limiter), node("b", RateLimiter, limiter)},
		Edges: []Edge{{From: "u", To: "app"}, {From: "app", To: "a"}, {From: "app", To: "b"}},
	}
	st := settle(t, g, tick)
	if st.Throughput != 50 || st.ErrorRate != 0.75 {
		t.Fatalf("expected a 25%% completion rate across two independent 50%% dependencies, got %+v", st)
	}
}

func TestFractionalTestRecordsExactEnd(t *testing.T) {
	r, err := Run(monolith(100, 1), Profile{Type: "ramp", PeakRPS: 200, DurationS: 1.25})
	if err != nil {
		t.Fatal(err)
	}
	last := r.Series[len(r.Series)-1]
	if last.T != 1.25 || last.RPS != 200 || r.FinalThroughput != 200 {
		t.Fatalf("expected the ramp to finish at 200 rps after 1.25 seconds, got %+v", last)
	}
}

func TestShortSpikeIsVisibleInSamples(t *testing.T) {
	r, err := Run(monolith(100, 1), Profile{Type: "spike", StartRPS: 100, PeakRPS: 10_000, DurationS: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Series) != 4 || r.Series[1].RPS != 10_000 || r.Series[2].RPS != 100 || r.BreakingAtS != r.Series[1].T {
		t.Fatalf("expected the start and end of the spike and its breaking time, got %+v", r)
	}
}

func TestRequestMixRoutesTrafficThroughSharedCapacity(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 1000 }),
			node("api", Gateway, nil),
			node("reads", RateLimiter, func(n *Node) { n.Capacity = 400 }),
			node("db", Database, nil),
		},
		Edges: []Edge{{From: "u", To: "api"}, {From: "api", To: "reads"}, {From: "api", To: "db"}, {From: "reads", To: "db"}},
		RequestTypes: []RequestType{
			{ID: "read", Label: "Reads", Weight: 80, Routes: []Edge{{From: "api", To: "reads"}}},
			{ID: "write", Label: "Writes", Weight: 20, Routes: []Edge{{From: "api", To: "db"}}},
		},
	}
	st := settle(t, g, tick)
	if math.Abs(st.Nodes["db"].In-600) > 1e-6 || math.Abs(st.Throughput-500) > 1e-6 {
		t.Fatalf("both streams should share the database's 500 rps capacity, got %+v", st)
	}
	read, write := st.Requests["read"], st.Requests["write"]
	if read.RPS != 800 || write.RPS != 200 || read.ErrorRate != 0.5 || write.ErrorRate != 0 {
		t.Fatalf("only reads should see rate limiter drops, got reads=%+v writes=%+v", read, write)
	}
	r, err := Run(g, Profile{Type: "soak", PeakRPS: 1000, DurationS: 1})
	if err != nil {
		t.Fatal(err)
	}
	if r.RequestTypes[0].PeakRPS != 800 || r.RequestTypes[0].MaxErrorRate != 0.5 || r.RequestTypes[1].Share != 0.2 ||
		math.Abs(r.RequestTypes[0].FinalThroughput+r.RequestTypes[1].FinalThroughput-r.FinalThroughput) > 1e-6 {
		t.Fatalf("unexpected request type report: %+v", r.RequestTypes)
	}
}

func TestQueuedRequestsKeepTheirRoutesWhileDraining(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 1000 }),
			node("q", Queue, func(n *Node) { n.Capacity = 100 }),
			node("a", Server, nil), node("b", Server, nil),
		},
		Edges: []Edge{{From: "u", To: "q"}, {From: "q", To: "a"}, {From: "q", To: "b"}},
		RequestTypes: []RequestType{
			{ID: "a", Weight: 80, Routes: []Edge{{From: "q", To: "a"}}},
			{ID: "b", Weight: 20, Routes: []Edge{{From: "q", To: "b"}}},
		},
	}
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	s.Step(tick)
	s.SetTotalRPS(0)
	st := s.Step(tick)
	if st.ClientRPS != 0 || math.Abs(st.EdgeFlow[1]-80) > 1e-6 || math.Abs(st.EdgeFlow[2]-20) > 1e-6 {
		t.Fatalf("queued types should keep their routes after clients stop, got %+v", st)
	}
}

func TestRequestMixRejectsInvalidRoutesAndWeights(t *testing.T) {
	g := monolith(100, 1)
	g.RequestTypes = []RequestType{{ID: "read", Weight: 1, Routes: []Edge{{From: "app", To: "u"}}}}
	if err := g.Validate(); err == nil {
		t.Fatal("unknown request route should be rejected")
	}
	g.RequestTypes[0].Routes = nil
	g.RequestTypes[0].Weight = 0
	if err := g.Validate(); err == nil {
		t.Fatal("request mix without positive weight should be rejected")
	}
}

func TestQueueableShareAcknowledgesBeforeWorkersAndRejectsOverflow(t *testing.T) {
	for _, kind := range []Kind{Queue, PubSub} {
		t.Run(string(kind), func(t *testing.T) {
			g := Graph{
				Nodes: []Node{
					node("u", Client, nil),
					node("api", Gateway, nil),
					node("q", kind, func(n *Node) { n.Capacity, n.MaxBacklog = 50, 10 }),
					node("worker", RateLimiter, func(n *Node) { n.Capacity = 60 }),
				},
				Edges: []Edge{{From: "u", To: "api"}, {From: "api", To: "worker"}, {From: "api", To: "q"}, {From: "q", To: "worker"}},
				RequestTypes: []RequestType{{
					ID: "order", Weight: 100, QueueableShare: 0.75,
					Routes: []Edge{{From: "api", To: "worker"}}, QueueRoutes: []Edge{{From: "api", To: "q"}},
				}},
			}
			s, err := New(g)
			if err != nil {
				t.Fatal(err)
			}
			s.SetTotalRPS(200)
			first := s.Step(tick)
			m := first.Requests["order"]
			if first.Nodes["q"].In != 150 || first.Nodes["q"].Backlog != 10 || first.Nodes["worker"].Dropped != 40 {
				t.Fatalf("unexpected queue or worker flow: %+v", first.Nodes)
			}
			if m.Queueable.RPS != 150 || m.Queueable.Throughput != 150 || m.Queueable.ErrorRate != 0 ||
				m.Synchronous.RPS != 50 || math.Abs(m.Synchronous.Throughput-30) > 1e-6 || math.Abs(first.Throughput-180) > 1e-6 {
				t.Fatalf("expected queue acceptance and separate worker outcomes, got %+v and %+v", m.Queueable, m.Synchronous)
			}
			next := s.Step(tick)
			if next.Nodes["q"].Dropped != 100 || math.Abs(next.Requests["order"].Queueable.Throughput-50) > 1e-6 {
				t.Fatalf("expected the full queue to accept only 50 req/s, got %+v", next)
			}
			report, err := Run(g, Profile{Type: "soak", PeakRPS: 200, DurationS: 1})
			if err != nil {
				t.Fatal(err)
			}
			req := report.RequestTypes[0]
			if req.QueueableShare != 0.75 || req.Queueable.PeakRPS != 150 || req.Synchronous.PeakRPS != 50 {
				t.Fatalf("bad request breakdown: %+v", req)
			}
		})
	}
}

func TestQueueablePathWithoutBrokerUsesRegularCompletion(t *testing.T) {
	g := monolith(450, 1)
	g.RequestTypes = []RequestType{{ID: "order", Weight: 1, QueueableShare: 1}}
	st := settle(t, g, tick)
	m := st.Requests["order"].Queueable
	if m.Throughput != 300 || m.ErrorRate != 0 {
		t.Fatalf("expected the ordinary server's 300 req/s completion rate, got %+v", m)
	}
}

func TestPubSubDeliversToEverySubscriber(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 400 }),
			node("topic", PubSub, nil),
			node("a", Server, nil),
			node("b", Server, func(n *Node) { n.Service = "aws.lambda" }),
		},
		Edges: []Edge{{From: "u", To: "topic"}, {From: "topic", To: "a"}, {From: "topic", To: "b"}},
	}
	st := settle(t, g, 5)
	for _, id := range []string{"a", "b"} {
		if in := st.Nodes[id].In; math.Abs(in-400) > 1 {
			t.Fatalf("%s should get every message (400 rps), got %.1f", id, in)
		}
	}
}

func TestValidateRejectsBadGraphs(t *testing.T) {
	cases := map[string]Graph{
		"cycle":     {Nodes: []Node{node("a", Server, nil), node("b", Server, nil)}, Edges: []Edge{{From: "a", To: "b"}, {From: "b", To: "a"}}},
		"unknown":   {Nodes: []Node{{ID: "x", Kind: "mainframe", Capacity: 1}}},
		"dangling":  {Nodes: []Node{node("a", Server, nil)}, Edges: []Edge{{From: "a", To: "zzz"}}},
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

func twinServers(rps float64, mod func(*Node)) Graph {
	return Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = rps }),
			node("lb", LoadBalancer, nil),
			node("a", Server, mod),
			node("b", Server, nil),
		},
		Edges: []Edge{{From: "u", To: "lb"}, {From: "lb", To: "a"}, {From: "lb", To: "b"}},
	}
}

func TestDownNodeIsRoutedAround(t *testing.T) {
	st := settle(t, twinServers(250, func(n *Node) { n.Degraded = 1 }), 5)
	if st.ErrorRate != 0 || st.Nodes["a"].In != 0 || math.Abs(st.Nodes["b"].In-250) > 1e-6 {
		t.Fatalf("load balancer should skip the down server: err=%v a=%v b=%v", st.ErrorRate, st.Nodes["a"].In, st.Nodes["b"].In)
	}
	g := monolith(200, 1)
	g.Nodes[2].Degraded = 1 // the only database
	if st := settle(t, g, 5); st.ErrorRate < 0.99 {
		t.Fatalf("a down database should fail everything, got err=%v", st.ErrorRate)
	}
}

func TestRetriesAmplifyLoadOnOverloadedNode(t *testing.T) {
	g := monolith(450, 1) // app saturates at 300
	plain := settle(t, g, 10)
	g.Nodes[1].Retries = 3
	retried := settle(t, g, 10)
	if retried.Nodes["app"].In <= plain.Nodes["app"].In || retried.Nodes["app"].Retried <= 0 {
		t.Fatalf("retries should add load: in %v -> %v, retried %v", plain.Nodes["app"].In, retried.Nodes["app"].In, retried.Nodes["app"].Retried)
	}
}

func TestTimeoutBelowLatencyFails(t *testing.T) {
	g := monolith(100, 1)
	g.Nodes[1].TimeoutMs = 10 // app alone takes 20ms
	if st := settle(t, g, 5); st.ErrorRate <= 0 {
		t.Fatalf("expected timeouts to fail requests, got %+v", st)
	}
}

func TestAutoscalingAddsReplicasAndRecovers(t *testing.T) {
	g := monolith(450, 1)
	g.Nodes[1].MaxReplicas, g.Nodes[1].ScaleDelayS, g.Nodes[1].MaxBacklog = 4, 2, 30
	g.Nodes[2].Capacity = 5000
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	var early, late State
	for i := 0; i < 100; i++ {
		st := s.Step(tick)
		if i == 18 { // backlog full, before the 2s scale delay
			early = st
		}
		late = st
	}
	if early.ErrorRate == 0 || late.Nodes["app"].Replicas < 2 || late.ErrorRate != 0 {
		t.Fatalf("expected errors, then scale-out and recovery: early err=%v, late replicas=%v err=%v",
			early.ErrorRate, late.Nodes["app"].Replicas, late.ErrorRate)
	}
}

func TestTailLatencyIsOrdered(t *testing.T) {
	st := settle(t, monolith(280, 1), 5)
	if !(st.P99Ms >= st.P95Ms && st.P95Ms >= st.LatencyMs && st.P99Ms > st.LatencyMs) {
		t.Fatalf("want p99 >= p95 >= mean, got %v %v %v", st.P99Ms, st.P95Ms, st.LatencyMs)
	}
}

func TestOutageWindowInLoadTest(t *testing.T) {
	g := twinServers(100, nil)
	g.Edges = []Edge{{From: "u", To: "lb"}, {From: "lb", To: "a"}} // no redundancy
	r, err := Run(g, Profile{Type: "soak", PeakRPS: 100, DurationS: 30, Outages: []Outage{{Node: "a", AtS: 10, ForS: 5}}})
	if err != nil {
		t.Fatal(err)
	}
	if r.MaxErrorRate < 0.99 || r.Series[len(r.Series)-1].ErrorRate != 0 {
		t.Fatalf("expected full outage then recovery: max err %v, final %+v", r.MaxErrorRate, r.Series[len(r.Series)-1])
	}
	for name, outages := range map[string][]Outage{
		"on a client":         {{Node: "u", AtS: 1, ForS: 1}},
		"on nothing":          {{Node: "ghost", AtS: 1, ForS: 1}},
		"after the test":      {{Node: "a", AtS: 30, ForS: 1}},
		"for no time":         {{Node: "a", AtS: 1}},
		"losing over 100%":    {{Node: "a", AtS: 1, ForS: 1, Lost: 1.1}},
		"faster than usual":   {{Node: "a", AtS: 1, ForS: 1, Slower: 0.5}},
		"far too slow":        {{Node: "a", AtS: 1, ForS: 1, Slower: 101}},
		"second of two wrong": {{Node: "a", AtS: 1, ForS: 1}, {Node: "a", AtS: -1, ForS: 1}},
		"too many":            slices.Repeat([]Outage{{Node: "a", AtS: 1, ForS: 1}}, maxOutages+1),
	} {
		if _, err := Run(g, Profile{Type: "soak", PeakRPS: 100, DurationS: 30, Outages: outages}); err == nil {
			t.Errorf("an outage %s should be rejected", name)
		}
	}
}

// at returns the sample taken when second s of the test ended.
func (r Report) at(s int) Sample { return r.Series[s-1] }

func TestSeveralOutagesInOneTest(t *testing.T) {
	r, err := Run(monolith(200, 1), Profile{Type: "soak", PeakRPS: 200, DurationS: 100, Outages: []Outage{
		{Node: "app", AtS: 10, ForS: 5},               // down
		{Node: "app", AtS: 30, ForS: 10, Lost: 0.5},   // 150 of 300 req/s left
		{Node: "db", AtS: 60, ForS: 10, Slower: 5},    // 100 of 500 req/s left
		{Node: "db", AtS: 65, ForS: 10, Lost: 0.9999}, // overlaps, and outlasts, the slowdown
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []struct {
		s      int
		failed float64
	}{{9, 0}, {14, 1}, {25, 0}, {39, 0.25}, {55, 0}, {64, 0.5}, {69, 1}, {74, 1}, {95, 0}} {
		if got := r.at(want.s).ErrorRate; math.Abs(got-want.failed) > 0.02 {
			t.Errorf("at %d s: want %.0f%% of requests failing, got %.1f%%", want.s, want.failed*100, got*100)
		}
	}
	if r.at(63).LatencyMs < 5*r.at(55).LatencyMs {
		t.Errorf("a slowed database should slow every request: %v ms, usually %v ms", r.at(63).LatencyMs, r.at(55).LatencyMs)
	}
}

func TestSlowdownKeepsTheSameWorkers(t *testing.T) {
	// 5 times slower is the same as a component built with 5 times the latency and a fifth of the capacity.
	slowed, err := New(monolith(80, 1))
	if err != nil {
		t.Fatal(err)
	}
	slowed.slower[2] = 5
	g := monolith(80, 1)
	g.Nodes[2].LatencyMs, g.Nodes[2].Capacity = 5*g.Nodes[2].LatencyMs, g.Nodes[2].Capacity/5
	built, _ := New(g)
	for range 300 {
		a, b := slowed.Step(tick), built.Step(tick)
		if math.Abs(a.LatencyMs-b.LatencyMs) > 1e-6 || a.Nodes["db"].Util != b.Nodes["db"].Util {
			t.Fatalf("got %+v, want %+v", a, b)
		}
	}
}

func TestValidateRejectsBadResilienceFields(t *testing.T) {
	for _, mod := range []func(*Node){
		func(n *Node) { n.Degraded = 1.5 },
		func(n *Node) { n.Retries = 11 },
		func(n *Node) { n.TimeoutMs = -1 },
		func(n *Node) { n.TargetUtil = 2 },
		func(n *Node) { n.MaxConcurrent = -1 },
	} {
		g := monolith(100, 1)
		mod(&g.Nodes[1])
		if err := g.Validate(); err == nil {
			t.Fatalf("expected an error for %+v", g.Nodes[1])
		}
	}
}

func TestBreakerStopsRetryStorm(t *testing.T) {
	g := monolith(800, 3) // app 900 rps, db 500 rps: the database is the bottleneck
	g.Nodes[2].Retries = 3
	storm := settle(t, g, 10)
	g.Nodes[2].BreakerThreshold, g.Nodes[2].BreakerCooldownS = 0.2, 5
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	var sawOpen bool
	var st State
	for i := 0; i < 100; i++ {
		st = s.Step(tick)
		sawOpen = sawOpen || st.Nodes["db"].BreakerOpen
	}
	if !sawOpen || st.Nodes["db"].In-st.Nodes["db"].Dropped >= storm.Nodes["db"].In {
		t.Fatalf("breaker should open and cut admitted load: open=%v admitted=%v storm=%v",
			sawOpen, st.Nodes["db"].In-st.Nodes["db"].Dropped, storm.Nodes["db"].In)
	}
}

func TestOpenBreakerFailuresAreNotRetriedAway(t *testing.T) {
	for _, retries := range []int{0, 3, 10} {
		g := monolith(100, 1)
		g.Nodes[2].Retries, g.Nodes[2].BreakerThreshold, g.Nodes[2].BreakerCooldownS = retries, 0.5, 30
		s, err := New(g)
		if err != nil {
			t.Fatal(err)
		}
		s.SetDegraded("db", 1)
		s.Step(tick)
		s.SetDegraded("db", 0) // healthy again, but the breaker still refuses 90% of calls
		var st State
		for i := 0; i < 20; i++ {
			st = s.Step(tick)
		}
		if !st.Nodes["db"].BreakerOpen || math.Abs(st.ErrorRate-0.9) > 1e-9 || math.Abs(st.Throughput-10) > 1e-9 {
			t.Errorf("retries=%d: open=%v errorRate=%v throughput=%v, want 0.9 and 10", retries, st.Nodes["db"].BreakerOpen, st.ErrorRate, st.Throughput)
		}
	}
}

func TestLoadTestNeedsUsers(t *testing.T) {
	g := Graph{Nodes: []Node{node("app", Server, nil)}}
	if _, err := Run(g, Profile{Type: "ramp", PeakRPS: 2000, DurationS: 10}); err == nil {
		t.Fatal("a design with no users should not pass a load test")
	}
}

func TestColdCacheWarmsAndOutageEmptiesIt(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			node("u", Client, func(n *Node) { n.RPS = 400 }),
			node("cache", Cache, func(n *Node) { n.WarmupS = 5 }),
			node("db", Database, func(n *Node) { n.Capacity = 1e4 }),
		},
		Edges: []Edge{{From: "u", To: "cache"}, {From: "cache", To: "db"}},
	}
	s, err := New(g)
	if err != nil {
		t.Fatal(err)
	}
	cold := s.Step(tick)
	for i := 0; i < 60; i++ {
		s.Step(tick)
	}
	warm := s.Step(tick)
	if cold.Nodes["db"].In <= warm.Nodes["db"].In || math.Abs(warm.Nodes["cache"].HitRate-0.8) > 1e-9 {
		t.Fatalf("cold cache should pass more to the db: cold=%v warm=%v hit=%v", cold.Nodes["db"].In, warm.Nodes["db"].In, warm.Nodes["cache"].HitRate)
	}
	s.SetDegraded("cache", 1)
	s.Step(tick)
	s.SetDegraded("cache", 0)
	if again := s.Step(tick); again.Nodes["cache"].HitRate > 0.1 {
		t.Fatalf("a restarted cache should be cold, hit=%v", again.Nodes["cache"].HitRate)
	}
}

func TestEdgeLatencyAddsToResponseTime(t *testing.T) {
	g := monolith(100, 1)
	near := settle(t, g, 2)
	g.Edges[1].LatencyMs = 80
	far := settle(t, g, 2)
	if math.Abs(far.LatencyMs-near.LatencyMs-80) > 1e-6 || far.P99Ms <= near.P99Ms {
		t.Fatalf("80ms edge should add 80ms: %v -> %v, p99 %v -> %v", near.LatencyMs, far.LatencyMs, near.P99Ms, far.P99Ms)
	}
	g.RequestTypes = []RequestType{{ID: "r", Label: "R", Weight: 1, Routes: []Edge{{From: "app", To: "db"}}}}
	if err := g.Validate(); err != nil {
		t.Fatalf("routes should match edges that carry latency: %v", err)
	}
	g.Edges = append(g.Edges, Edge{From: "app", To: "db"})
	if g.Validate() == nil {
		t.Fatal("duplicate edge with different latency should be rejected")
	}
}

func TestReadReplicasServeReadsOnly(t *testing.T) {
	mix := func(writes bool) Graph {
		g := monolith(900, 5) // db primary 500 rps
		g.Nodes[2].ReadReplicas = 2
		g.RequestTypes = []RequestType{{ID: "q", Label: "Q", Weight: 1, Writes: writes}}
		return g
	}
	if st := settle(t, mix(false), 5); st.ErrorRate != 0 {
		t.Fatalf("reads should spread over replicas, got err=%v", st.ErrorRate)
	}
	if st := settle(t, mix(true), 5); st.Nodes["db"].Util < 1 || st.ErrorRate == 0 {
		t.Fatalf("writes should still saturate the primary, got util=%v err=%v", st.Nodes["db"].Util, st.ErrorRate)
	}
}

func TestValidateRejectsBadRound2Fields(t *testing.T) {
	for _, mod := range []func(*Graph){
		func(g *Graph) { g.Nodes[1].BreakerThreshold = 2 },
		func(g *Graph) { g.Nodes[1].WarmupS = -1 },
		func(g *Graph) { g.Nodes[2].ReadReplicas = 101 },
		func(g *Graph) { g.Edges[0].LatencyMs = 2e4 },
	} {
		g := monolith(100, 1)
		mod(&g)
		if g.Validate() == nil {
			t.Fatalf("expected an error for %+v", g)
		}
	}
}

func TestSlowDependencyFillsServerWithLimit(t *testing.T) {
	if st := settle(t, limited(200, 0, 5000), 60); st.ErrorRate != 0 || st.Nodes["app"].AtLimit {
		t.Fatalf("without a limit a slow database should only add latency, got %+v", st)
	}
	st := settle(t, limited(200, 200, 5000), 60)
	app := st.Nodes["app"]
	// 200 requests at once, about 5 s each, is 40 req/s.
	if !app.AtLimit || math.Abs(app.LimitRPS-40) > 1 || math.Abs(st.ErrorRate-0.8) > 0.01 || math.Abs(app.InProgress-200) > 1 {
		t.Fatalf("the server should fill up and fail 80%% of requests, got error rate %v and %+v", st.ErrorRate, app)
	}
	early := settle(t, limited(200, 200, 5000), 0.5)
	if n := early.Nodes["app"].InProgress; n < 80 || n > 105 || early.Nodes["app"].AtLimit {
		t.Fatalf("200 req/s should take a second to fill 200 places, got %v after half of one", n)
	}
	for _, st := range []State{st, early, settle(t, limited(200, 230, 1000), 60)} {
		app := st.Nodes["app"]
		if room := app.LimitRPS; room > 0 && math.Abs(app.In/room-app.Util) > 1e-9 {
			t.Fatalf("%v req/s of %v should be %v busy", app.In, room, app.Util)
		}
	}
}

func TestTimeoutAndBreakerFreeTheServer(t *testing.T) {
	served := func(mod func(*Node)) float64 {
		g := limited(200, 200, 5000)
		// Half the requests need only the cache, so they depend on the server having room.
		g.Nodes = append(g.Nodes, node("cache", Cache, func(n *Node) { n.HitRate = 1 }))
		g.Edges = append(g.Edges, Edge{From: "app", To: "cache"})
		g.RequestTypes = []RequestType{
			{ID: "fast", Weight: 1, Routes: []Edge{{From: "app", To: "cache"}}},
			{ID: "slow", Weight: 1, Routes: []Edge{{From: "app", To: "db"}}},
		}
		mod(&g.Nodes[2])
		return settle(t, g, 60).Requests["fast"].Throughput
	}
	plain := served(func(*Node) {})
	timeout := served(func(n *Node) { n.TimeoutMs = 500 })
	// A 4 s timeout leaves room for only 143 of the 200 requests: slow ones average 2.75 s.
	// With a breaker as well, most calls to the database are refused at once.
	late := served(func(n *Node) { n.TimeoutMs = 4000 })
	breaker := served(func(n *Node) { n.TimeoutMs, n.BreakerThreshold, n.BreakerCooldownS = 4000, 0.3, 600 })
	if plain > 45 || timeout < 99 || math.Abs(late-72) > 3 || breaker < 99 {
		t.Fatalf("of 100 fast req/s: %v served, %v with a timeout, %v with a long timeout, %v with a breaker too", plain, timeout, late, breaker)
	}
}

func TestOutageEmptiesTheServer(t *testing.T) {
	s, err := New(limited(200, 200, 5000))
	if err != nil {
		t.Fatal(err)
	}
	for range 100 {
		s.Step(tick)
	}
	s.SetDegraded("app", 1)
	if app := s.Step(tick).Nodes["app"]; app.InProgress != 0 || app.AtLimit {
		t.Fatalf("a server that is down holds nothing, got %+v", app)
	}
	s.SetDegraded("app", 0)
	if app := s.Step(tick).Nodes["app"]; app.InProgress > 25 {
		t.Fatalf("a restarted server should start empty, got %+v", app)
	}
}

func TestRequestLimitDoesNotFlicker(t *testing.T) {
	for _, limit := range []int{3, 10, 20} { // calls of 4 ms, far shorter than a tick
		g := limited(600, limit, 2)
		g.Nodes[1].Capacity, g.Nodes[1].LatencyMs = 3000, 2
		s, err := New(g)
		if err != nil {
			t.Fatal(err)
		}
		low, high := math.Inf(1), 0.0
		for k := range 2000 {
			if st := s.Step(tick); k > 1900 {
				low, high = min(low, st.Throughput), max(high, st.Throughput)
			}
		}
		if high-low > 1 {
			t.Errorf("limit %d: throughput swings between %v and %v", limit, low, high)
		}
	}
}

func TestLoadTestReportsServersAtTheirLimit(t *testing.T) {
	p := Profile{Type: "soak", PeakRPS: 200, DurationS: 10}
	r, err := Run(limited(200, 200, 5000), p)
	if err != nil || len(r.AtLimit) != 1 || r.AtLimit[0] != "app" || r.FirstSaturated != "app" {
		t.Fatalf("expected app at its limit, got %v, first %q, %v", r.AtLimit, r.FirstSaturated, err)
	}
	if r, _ := Run(limited(200, 0, 5000), p); len(r.AtLimit) != 0 {
		t.Fatalf("no limit was set, got %v", r.AtLimit)
	}
}

func TestTrafficShapes(t *testing.T) {
	day := Profile{Type: "day", StartRPS: 100, PeakRPS: 500, DurationS: 86400}
	custom := Profile{Type: "custom", DurationS: 120, Points: [][2]float64{{10, 100}, {20, 300}, {60, 0}}}
	for _, c := range []struct {
		p       Profile
		at, rps float64
	}{
		{day, 0, 100}, {day, 21600, 300}, {day, 43200, 500}, {day, 86400, 100},
		{custom, 0, 100}, {custom, 10, 100}, {custom, 15, 200}, {custom, 20, 300}, {custom, 40, 150}, {custom, 60, 0}, {custom, 120, 0},
	} {
		if err := c.p.Validate(); err != nil {
			t.Fatal(err)
		}
		if got := c.p.target(c.at); math.Abs(got-c.rps) > 1e-6 {
			t.Errorf("%s at %v s: want %v req/s, got %v", c.p.Type, c.at, c.rps, got)
		}
	}
	for name, p := range map[string]Profile{
		"no points":        {Type: "custom", DurationS: 60},
		"one point":        {Type: "custom", DurationS: 60, Points: [][2]float64{{0, 1}}},
		"out of order":     {Type: "custom", DurationS: 60, Points: [][2]float64{{5, 1}, {5, 2}}},
		"negative traffic": {Type: "custom", DurationS: 60, Points: [][2]float64{{0, 1}, {5, -2}}},
		"not a number":     {Type: "custom", DurationS: 60, Points: [][2]float64{{0, 1}, {math.NaN(), 2}}},
		"too many points":  {Type: "custom", DurationS: 60, Points: make([][2]float64, maxPoints+1)},
		"over a day":       {Type: "soak", DurationS: 86401},
	} {
		if p.Validate() == nil {
			t.Errorf("%s should be rejected", name)
		}
	}
}

// TestLongTestsMatchAnEvenTick checks that skipping quickly through hours of traffic finds the
// same trouble as simulating every tenth of a second of them.
func TestLongTestsMatchAnEvenTick(t *testing.T) {
	scaled := monolith(100, 1)
	scaled.Nodes[1].MaxReplicas, scaled.Nodes[2].Replicas = 8, 4
	queued := monolith(100, 4)
	queued.Nodes = append(queued.Nodes, node("q", Queue, func(n *Node) { n.Capacity = 350 }))
	queued.Edges = []Edge{{From: "u", To: "app"}, {From: "app", To: "q"}, {From: "q", To: "db"}}
	full := limited(100, 60, 200)
	for name, c := range map[string]struct {
		g    Graph
		peak float64
	}{"overloaded at the peak": {monolith(100, 1), 330}, "autoscaled": {scaled, 1500}, "queue that fills and drains": {queued, 500}, "server full of waiting requests": {full, 400}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			p := Profile{Type: "day", StartRPS: 50, PeakRPS: c.peak, DurationS: 7200, Outages: []Outage{{Node: "db", AtS: 1000, ForS: 120, Slower: 4}}}
			got, err := Run(c.g, p)
			if err != nil {
				t.Fatal(err)
			}
			s, _ := New(c.g)
			var latency, p99, failed, broke, replicas float64
			for k := 1; k <= 72000; k++ {
				at := float64(k) * tick
				s.SetTotalRPS(p.target(at))
				if s.slower[2] = 1; at > 1000 && at <= 1120 {
					s.slower[2] = 4
				}
				st := s.Step(tick)
				latency, p99, failed, replicas = max(latency, st.LatencyMs), max(p99, st.P99Ms), max(failed, st.ErrorRate), max(replicas, st.Nodes["app"].Replicas)
				if broke == 0 && st.ErrorRate > breakingError {
					broke = at
				}
			}
			near(t, "worst latency", got.PeakLatencyMs, latency, 0.03)
			near(t, "worst p99", got.PeakP99Ms, p99, 0.03)
			if math.Abs(got.MaxErrorRate-failed) > 0.01 || math.Abs(got.BreakingAtS-broke) > 30 {
				t.Errorf("failures peak at %.3f and begin at %.0f s, want %.3f and %.0f s", got.MaxErrorRate, got.BreakingAtS, failed, broke)
			}
			if r := got.PeakReplicas["app"]; r != 0 && r != replicas {
				t.Errorf("scaled to %v replicas, want %v", r, replicas)
			}
			if len(got.Series) < 400 || len(got.Series) > 600 {
				t.Errorf("want about 600 samples, got %d", len(got.Series))
			}
		})
	}
}

func TestLongTestsShowShortFailures(t *testing.T) {
	r, err := Run(monolith(100, 1), Profile{Type: "soak", PeakRPS: 100, DurationS: 86400, Outages: []Outage{{Node: "app", AtS: 40000, ForS: 2}}})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(r.Series, func(s Sample) bool { return s.ErrorRate == 1 }) {
		t.Fatal("two seconds of a day should still show in the samples")
	}
}

func TestTimeSpentAddsUp(t *testing.T) {
	designs := accuracyDesigns()
	troubled := monolith(100, 2)
	troubled.Nodes[2].TimeoutMs, troubled.Nodes[2].Retries, troubled.Nodes[2].Degraded = 60, 2, 0.6
	designs["timeouts and retries"] = troubled
	designs["database down"] = monolith(100, 2)
	designs["database down"].Nodes[2].Degraded = 1
	designs["held requests"] = limited(100, 60, 200)
	queued := monolith(100, 4)
	queued.Nodes = append(queued.Nodes, node("q", Queue, nil))
	queued.Edges = []Edge{{From: "u", To: "app"}, {From: "app", To: "q"}, {From: "q", To: "db"}}
	queued.RequestTypes = []RequestType{{ID: "read", Weight: 1}, {ID: "email", Weight: 1, QueueableShare: 0.5}}
	designs["queued work"] = queued
	hot := monolith(100, 20)
	hot.Nodes[2].Shards, hot.Nodes[2].HotShare, hot.Nodes[2].Retries, hot.Nodes[2].TimeoutMs = 4, 0.6, 2, 500
	hot.Nodes = append(hot.Nodes, node("log", Storage, nil))
	hot.Edges = append(hot.Edges, Edge{From: "db", To: "log", LatencyMs: 5})
	designs["hot shard"] = hot
	for name, g := range designs {
		full := fullLoad(t, g)
		if math.IsInf(full, 1) || full < 1 {
			full = 300
		}
		for _, load := range []float64{0.2, 0.9, 1.3} {
			s, _ := New(g)
			s.SetTotalRPS(load * full)
			for range 200 {
				st, spent := s.Step(tick), s.TimeSpent()
				sum := spent.NetworkMs
				for id, part := range spent.Nodes {
					if part.WorkMs < 0 || part.WaitMs < 0 {
						t.Fatalf("%s: %s spends %+v", name, id, part)
					}
					sum += part.WorkMs + part.WaitMs
				}
				if math.Abs(sum-st.LatencyMs) > 1e-6*st.LatencyMs {
					t.Fatalf("%s: parts add up to %v ms of %v ms", name, sum, st.LatencyMs)
				}
			}
		}
	}
}

func TestTimeSpentNamesTheCause(t *testing.T) {
	far := accuracyDesigns()["distant region"]
	r, err := Run(far, Profile{Type: "ramp", StartRPS: 10, PeakRPS: 100, DurationS: 30})
	if err != nil {
		t.Fatal(err)
	}
	if got := r.Slowest.NetworkMs; math.Abs(got-80) > 1e-6 {
		t.Errorf("the connection takes 80 ms, got %v", got)
	}
	// A cache answers most requests, so its database takes less of the average response.
	cached := Graph{Nodes: []Node{node("u", Client, func(n *Node) { n.RPS = 10 }), node("c", Cache, func(n *Node) { n.HitRate, n.LatencyMs = 0.8, 1 }), node("db", Database, func(n *Node) { n.LatencyMs = 50 })},
		Edges: []Edge{{From: "u", To: "c"}, {From: "c", To: "db"}}}
	if r, _ = Run(cached, Profile{Type: "soak", PeakRPS: 1, DurationS: 5}); math.Abs(r.Slowest.Nodes["db"].WorkMs-10) > 0.01 {
		t.Errorf("a fifth of requests spend 50 ms in the database, got %+v", r.Slowest.Nodes["db"])
	}
	// Overloaded, the time goes to waiting for the busy component.
	r, _ = Run(monolith(100, 1), Profile{Type: "soak", PeakRPS: 400, DurationS: 30})
	if app := r.Slowest.Nodes["app"]; app.WaitMs < 0.8*r.PeakLatencyMs {
		t.Errorf("want most of %v ms spent waiting for the app, got %+v", r.PeakLatencyMs, app)
	}
}

func TestWritesPassThroughCaches(t *testing.T) {
	g := Graph{
		Nodes:        []Node{node("u", Client, func(n *Node) { n.RPS = 100 }), node("cdn", CDN, func(n *Node) { n.HitRate = 0.9 }), node("app", Server, nil), node("c", Cache, func(n *Node) { n.HitRate = 0.8 }), node("db", Database, nil)},
		Edges:        []Edge{{From: "u", To: "cdn"}, {From: "cdn", To: "app"}, {From: "app", To: "c"}, {From: "c", To: "db"}},
		RequestTypes: []RequestType{{ID: "read", Weight: 80}, {ID: "write", Weight: 20, Writes: true}},
	}
	st := steady(t, g, 100)
	for id, want := range map[string]float64{"app": 80*0.1 + 20, "c": 80*0.1 + 20, "db": 80*0.1*0.2 + 20} {
		if got := st.Nodes[id].In; math.Abs(got-want) > 0.01 {
			t.Errorf("%s: want %v req/s, got %v", id, want, got)
		}
	}
	if read, write := st.Requests["read"].LatencyMs, st.Requests["write"].LatencyMs; write < 2*read {
		t.Errorf("writes wait for the database every time: %v ms against %v ms for reads", write, read)
	}
}

func TestHotShard(t *testing.T) {
	split := func(shards int, hot float64) Graph { // shards of 500 req/s
		g := monolith(100, 20)
		g.Nodes[2].Shards, g.Nodes[2].HotShare = shards, hot
		return g
	}
	if st := steady(t, split(4, 0), 1500); st.ErrorRate > 1e-9 || math.Abs(st.Nodes["db"].Util-0.75) > 1e-9 || st.Nodes["db"].LimitRPS != 2000 {
		t.Errorf("four even shards take 2,000 req/s, got %+v", st.Nodes["db"])
	}
	st := steady(t, split(4, 0.5), 1500) // 750 req/s for one shard, 250 for each other
	if db := st.Nodes["db"]; math.Abs(db.Util-1.5) > 1e-9 || math.Abs(db.OthersUtil-0.5) > 1e-9 || math.Abs(db.LimitRPS-1000) > 1e-6 {
		t.Errorf("want the busiest shard at 150%%, the others at 50%% and room for 1,000 req/s, got %+v", db)
	}
	if want := 250.0 / 1500; math.Abs(st.ErrorRate-want) > 1e-3 {
		t.Errorf("only what the busiest shard can't take fails: want %.3f, got %.3f", want, st.ErrorRate)
	}
	// Retries go back to the shard that failed.
	g := split(4, 0.5)
	g.Nodes[2].Retries = 3
	if db := steady(t, g, 1500).Nodes["db"]; db.Util < 1.8 || math.Abs(db.OthersUtil-0.5) > 1e-6 {
		t.Errorf("retries should load the busiest shard only, got %+v", db)
	}
	// Replicas and read replicas are per shard.
	g = split(4, 0)
	g.Nodes[2].Replicas, g.Nodes[2].ReadReplicas = 2, 1
	if db := steady(t, g, 5900).Nodes["db"]; math.Abs(db.LimitRPS-6000) > 1 {
		t.Errorf("4 shards of 2 + 1 replicas take 6,000 reads a second, got %v", db.LimitRPS)
	}
	// Below an even split there is no busiest shard, and only databases have shards.
	if got, want := steady(t, split(4, 0.1), 1500), steady(t, split(4, 0), 1500); got.LatencyMs != want.LatencyMs {
		t.Errorf("a share below 1/shards is an even split")
	}
	g = monolith(100, 1)
	g.Nodes[1].Shards = 10
	if st := steady(t, g, 200); math.Abs(st.Nodes["app"].Util-200.0/300) > 1e-9 {
		t.Errorf("servers have no shards, got %+v", st.Nodes["app"])
	}
}

func TestReportAveragesUsage(t *testing.T) {
	g := monolith(100, 1)
	g.Nodes[1].MaxReplicas, g.Nodes[1].ScaleDelayS = 4, 1
	r, err := Run(g, Profile{Type: "custom", DurationS: 100, Points: [][2]float64{{0, 100}, {50, 100}, {50.1, 900}, {100, 900}}})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(r.MeanIn["app"]-500) > 5 || math.Abs(r.MeanIn["u"]-500) > 5 {
		t.Errorf("100 req/s for half the test and 900 for the other half is 500 on average, got %v", r.MeanIn)
	}
	if got := r.MeanReplicas["app"]; r.PeakReplicas["app"] != 4 || got < 2.2 || got > 2.6 {
		t.Errorf("one replica for half the test and four for most of the rest, got %v on average", got)
	}
}

func TestReportShowsWorkLostAfterQueues(t *testing.T) {
	g := Graph{
		Nodes:        []Node{node("u", Client, nil), node("q", Queue, func(n *Node) { n.Capacity = 600 }), node("w", Server, nil)}, // workers take 300 req/s
		Edges:        []Edge{{From: "u", To: "q"}, {From: "q", To: "w"}},
		RequestTypes: []RequestType{{ID: "o", Label: "Order", Weight: 1, QueueableShare: 1}},
	}
	r, err := Run(g, Profile{Type: "soak", PeakRPS: 600, DurationS: 120})
	if err != nil {
		t.Fatal(err)
	}
	if r.MaxErrorRate != 0 || math.Abs(r.LostQueued-0.5) > 0.03 {
		t.Errorf("users see no failures, but half of the orders are lost: got %.2f and %.2f", r.MaxErrorRate, r.LostQueued)
	}
	g.Nodes[1].Capacity = 200
	if r, _ = Run(g, Profile{Type: "soak", PeakRPS: 600, DurationS: 60}); r.LostQueued != 0 || math.Abs(r.LeftInQueues-24000) > 500 {
		t.Errorf("400 orders a second stay behind for a minute: got %.0f, and lost %.2f", r.LeftInQueues, r.LostQueued)
	}
	g.RequestTypes = nil // users wait for the workers, so they see these failures
	g.Nodes[1].Capacity = 600
	if r, _ = Run(g, Profile{Type: "soak", PeakRPS: 600, DurationS: 60}); r.LostQueued != 0 || r.MaxErrorRate < 0.4 {
		t.Errorf("want visible failures only, got %.2f and %.2f", r.MaxErrorRate, r.LostQueued)
	}
}
