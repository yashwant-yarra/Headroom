package engine

import (
	"math"
	"slices"
	"testing"
)

func priced(g Graph) Option {
	usd := map[Kind]float64{Server: 70, Database: 200, Cache: 90, LoadBalancer: 20, Queue: 30, Gateway: 40}
	o := Option{Graph: g, Prices: map[string]Price{}}
	for _, n := range g.Nodes {
		o.Prices[n.ID] = Price{Month: usd[n.Kind]}
	}
	return o
}

func limit(v float64) *float64 { return &v }

// with returns g with the plan's settings.
func (p Plan) with(t *testing.T, g Graph) Graph {
	t.Helper()
	g.Nodes = slices.Clone(g.Nodes)
	for _, s := range p.Settings {
		i := slices.IndexFunc(g.Nodes, func(n Node) bool { return n.ID == s.Node })
		n := &g.Nodes[i]
		switch s.Field {
		case "replicas":
			n.Replicas = int(s.Value)
		case "maxReplicas":
			n.MaxReplicas = int(s.Value)
		case "readReplicas":
			n.ReadReplicas = int(s.Value)
		case "shards":
			n.Shards = int(s.Value)
		case "capacity":
			n.Capacity = s.Value
		case "maxBacklog":
			n.MaxBacklog = s.Value
		default:
			t.Fatalf("unknown setting %q", s.Field)
		}
	}
	return g
}

// checked finds the cheapest design and checks that it does what the plan says.
func checked(t *testing.T, options []Option, p Profile, goals Goals) (Plan, Graph, float64) {
	t.Helper()
	plan, err := Cheapest(options, p, goals)
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Met {
		t.Fatalf("found nothing: %+v", plan)
	}
	o := options[plan.Option]
	g := plan.with(t, o.Graph)
	r, err := Run(g, p.scaled(1+goals.Spare))
	if err != nil {
		t.Fatal(err)
	}
	if goals.P99Ms != nil && r.PeakP99Ms > *goals.P99Ms || r.MaxErrorRate > 0.01 {
		t.Errorf("misses the targets: p99 %.0f ms, failures %.2f%%", r.PeakP99Ms, r.MaxErrorRate*100)
	}
	return plan, g, o.cost(g, r)
}

func TestCheapestMatchesTryingEverything(t *testing.T) {
	for name, reads := range map[string]float64{"reads": 1, "mostly reads": 0.8, "writes": 0} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			g := monolith(200, 1)
			g.RequestTypes = []RequestType{{ID: "r", Label: "Read", Weight: reads}, {ID: "w", Label: "Write", Weight: 1 - reads, Writes: true}}
			p := Profile{Type: "ramp", PeakRPS: 1500, DurationS: 30}
			o := priced(g)
			_, got, cost := checked(t, []Option{o}, p, Goals{P99Ms: limit(400)})

			least := math.Inf(1)
			var best Graph
			for app := 4; app <= 9; app++ {
				for shards := 1; shards <= 6; shards++ {
					for readers := 0; readers <= 5; readers++ {
						try := g
						try.Nodes = slices.Clone(g.Nodes)
						try.Nodes[1].Replicas, try.Nodes[2].Shards, try.Nodes[2].ReadReplicas = app, shards, readers
						if r, _ := Run(try, p); r.PeakP99Ms <= 400 && r.MaxErrorRate <= 0.01 {
							if usd := o.cost(try, r); usd < least {
								least, best = usd, try
							}
						}
					}
				}
			}
			if cost > least+0.01 {
				t.Errorf("costs $%.0f with %+v, but $%.0f does with %+v", cost, got.Nodes[1:], least, best.Nodes[1:])
			}
		})
	}
}

func TestCheapestKeepsWhatWorks(t *testing.T) {
	g := monolith(200, 5)
	g.Nodes[1].TimeoutMs, g.Nodes[2].Replicas = 2000, 3
	plan, got, cost := checked(t, []Option{priced(g)}, Profile{Type: "soak", PeakRPS: 200, DurationS: 30}, Goals{P99Ms: limit(500)})
	if cost != 270 || got.Nodes[1].TimeoutMs != 2000 {
		t.Errorf("one of each is enough, got $%.0f: %+v", cost, plan.Settings)
	}
	again, err := Cheapest([]Option{priced(got)}, Profile{Type: "soak", PeakRPS: 200, DurationS: 30}, Goals{P99Ms: limit(500)})
	if err != nil || len(again.Settings) != 0 {
		t.Errorf("the cheapest design needs no changes, got %+v (%v)", again.Settings, err)
	}
}

func TestCheapestPicksTheBetterOption(t *testing.T) {
	plain := monolith(200, 1)
	cached := monolith(200, 1)
	cached.Nodes = append(cached.Nodes, node("cache", Cache, nil))
	cached.Edges = []Edge{{From: "u", To: "app"}, {From: "app", To: "cache"}, {From: "cache", To: "db"}}
	options := []Option{priced(plain), priced(cached)}
	for rps, want := range map[float64]int{200: 0, 4000: 1} {
		if plan, _, _ := checked(t, options, Profile{Type: "ramp", PeakRPS: rps, DurationS: 30}, Goals{P99Ms: limit(500)}); plan.Option != want {
			t.Errorf("at %v req/s: picked option %d", rps, plan.Option)
		}
	}
}

func TestCheapestLeavesRoom(t *testing.T) {
	p := Profile{Type: "soak", PeakRPS: 1000, DurationS: 30}
	_, _, tight := checked(t, []Option{priced(monolith(200, 1))}, p, Goals{P99Ms: limit(500)})
	_, g, roomy := checked(t, []Option{priced(monolith(200, 1))}, p, Goals{P99Ms: limit(500), Spare: 0.5})
	if roomy <= tight || g.Nodes[1].Replicas < 5 {
		t.Errorf("50%% spare costs $%.0f and none costs $%.0f", roomy, tight)
	}
}

func TestCheapestDoesNotHideLostWork(t *testing.T) {
	// Users only wait for the queue, so nothing they see says that workers fall behind.
	g := Graph{
		Nodes:        []Node{node("u", Client, nil), node("q", Queue, func(n *Node) { n.MaxBacklog = 500 }), node("w", Server, nil), node("db", Database, nil)},
		Edges:        []Edge{{From: "u", To: "q"}, {From: "q", To: "w"}, {From: "w", To: "db"}},
		RequestTypes: []RequestType{{ID: "o", Label: "Order", Weight: 1, Writes: true, QueueableShare: 1}},
	}
	p := Profile{Type: "spike", StartRPS: 300, PeakRPS: 3000, DurationS: 120}
	_, got, _ := checked(t, []Option{priced(g)}, p, Goals{})
	s, _ := New(got)
	var st State
	var lost, arrived float64
	for at := tick; at < p.DurationS; at += tick {
		s.SetTotalRPS(p.target(at))
		st = s.Step(tick)
		lost += st.Nodes["w"].Dropped + st.Nodes["db"].Dropped + st.Nodes["q"].Dropped
		arrived += st.ClientRPS
	}
	if lost > 0.01*arrived {
		t.Errorf("loses %.1f%% of orders behind the queue", 100*lost/arrived)
	}
	if left := st.Nodes["q"].Backlog; left > got.Nodes[1].Capacity {
		t.Errorf("%.0f orders are still waiting at the end", left)
	}
	if got.Nodes[2].Replicas >= 10 {
		t.Errorf("the queue smooths the spike, so %d workers are too many", got.Nodes[2].Replicas)
	}
}

func TestCheapestScalesOverADay(t *testing.T) {
	p := Profile{Type: "day", StartRPS: 200, PeakRPS: 6000, DurationS: 24 * 3600}
	_, g, cost := checked(t, []Option{priced(monolith(200, 1))}, p, Goals{P99Ms: limit(800)})
	if app := g.Nodes[1]; app.MaxReplicas < 20 || app.Replicas > 8 {
		t.Errorf("a quiet night needs few servers and a busy day many, got %d to %d", app.Replicas, app.MaxReplicas)
	}
	if fixed := 20*70 + 12*200.0; cost >= fixed {
		t.Errorf("costs $%.0f, and a fixed size costs $%.0f", cost, fixed)
	}
}

func TestCheapestSaysWhenNothingWorks(t *testing.T) {
	g := monolith(200, 1)
	g.Nodes = append(g.Nodes, node("api", External, nil)) // 100 req/s, and more can't be bought
	g.Edges = append(g.Edges, Edge{From: "app", To: "api"})
	plan, err := Cheapest([]Option{priced(g)}, Profile{Type: "ramp", PeakRPS: 1000, DurationS: 30}, Goals{P99Ms: limit(3000)})
	if err != nil || plan.Met || plan.Full != "api" || plan.Then.MaxErrorRate < 0.5 {
		t.Errorf("want api to be in the way, got %+v (%v)", plan, err)
	}
	plan, err = Cheapest([]Option{priced(monolith(200, 1))}, Profile{Type: "ramp", PeakRPS: 1000, DurationS: 30}, Goals{P99Ms: limit(1)})
	if err != nil || plan.Met || plan.Full != "" || plan.Then.PeakP99Ms < 50 {
		t.Errorf("no size makes 35 ms of work take 1 ms, got %+v (%v)", plan, err)
	}
}

func TestCheapestRejectsBadInput(t *testing.T) {
	good, p := []Option{priced(monolith(200, 1))}, Profile{Type: "ramp", PeakRPS: 1000, DurationS: 30}
	dear := priced(monolith(200, 1))
	dear.Prices["app"] = Price{Month: -1}
	for name, try := range map[string]func() (Plan, error){
		"no design":    func() (Plan, error) { return Cheapest(nil, p, Goals{}) },
		"many designs": func() (Plan, error) { return Cheapest(slices.Repeat(good, maxOptions+1), p, Goals{}) },
		"bad price":    func() (Plan, error) { return Cheapest([]Option{dear}, p, Goals{}) },
		"bad target":   func() (Plan, error) { return Cheapest(good, p, Goals{P99Ms: limit(math.NaN())}) },
		"bad spare":    func() (Plan, error) { return Cheapest(good, p, Goals{Spare: -1}) },
		"bad test":     func() (Plan, error) { return Cheapest(good, Profile{Type: "ramp"}, Goals{}) },
		"empty design": func() (Plan, error) { return Cheapest([]Option{{}}, p, Goals{}) },
		"nobody visits": func() (Plan, error) {
			return Cheapest([]Option{{Graph: Graph{Nodes: []Node{node("a", Server, nil)}}}}, p, Goals{})
		},
	} {
		if _, err := try(); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}
