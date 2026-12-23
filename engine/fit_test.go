package engine

import (
	"fmt"
	"math"
	"math/rand/v2"
	"testing"
)

// loadTest follows every request through g at each level of traffic, as a real load test would.
func loadTest(g Graph, levels []float64, seconds float64, seed uint64) []Measurement {
	r := rand.New(rand.NewPCG(seed, 2))
	var rows []Measurement
	for _, rps := range levels {
		all := replay(g, steadyStarts(rps, int(rps*seconds), r), r)
		all = all[len(all)/4:] // once things have settled
		failed := 0.0
		for _, q := range all {
			if q.dropped {
				failed += 1 / float64(len(all))
			}
		}
		mean, p95, p99 := measured(all)
		rows = append(rows, Measurement{RPS: rps, LatencyMs: mean, P95Ms: p95, P99Ms: p99, ErrorRate: &failed})
	}
	return rows
}

func settingOf(f FitReport, node, field string, otherwise float64) float64 {
	for _, s := range f.Settings {
		if s.Node == node && s.Field == field {
			return s.Value
		}
	}
	return otherwise
}

func TestFitFindsRealSettings(t *testing.T) {
	for _, real := range []struct{ capacity, latency, replicas, buffer float64 }{{420, 35, 1, 0}, {80, 120, 3, 400}, {5000, 4, 2, 0}} {
		for _, levels := range [][]float64{{0.2, 0.4, 0.6, 0.8, 0.9, 1.15}, {0.3, 0.7, 0.92}, {0.5, 1.3}} {
			t.Run(fmt.Sprintf("%v at %v", real, levels), func(t *testing.T) {
				t.Parallel()
				g := monolith(1, 1)
				db := &g.Nodes[2]
				db.Capacity, db.LatencyMs, db.Replicas, db.MaxBacklog = real.capacity, real.latency, int(real.replicas), real.buffer
				alone := Graph{Nodes: []Node{g.Nodes[0], *db}, Edges: []Edge{{From: "u", To: "db"}}}
				var rps []float64
				for _, l := range levels {
					rps = append(rps, l*real.capacity*real.replicas)
				}
				rows := loadTest(alone, rps, max(60, 60_000/rps[0]), 1)
				db.Capacity, db.LatencyMs, db.MaxBacklog = 500, 15, 0 // what the simulator would assume
				f, err := FitTo(g, "db", true, rows)
				if err != nil {
					t.Fatal(err)
				}
				near(t, "capacity", settingOf(f, "db", "capacity", 500), real.capacity, 0.07)
				near(t, "latency", settingOf(f, "db", "latencyMs", 15), real.latency, 0.07)
				if f.LatencyOff > 0.12 {
					t.Errorf("expected latency is %.0f%% off", f.LatencyOff*100)
				}
				if f.CapacityLow > real.capacity*1.02 || f.CapacityHigh != 0 && f.CapacityHigh < real.capacity*0.98 {
					t.Errorf("capacity %v is outside %v..%v", real.capacity, f.CapacityLow, f.CapacityHigh)
				}
				if len(f.Expected) != len(rows) {
					t.Errorf("%d rows for %d measurements", len(f.Expected), len(rows))
				}
			})
		}
	}
}

func TestFitWholeDesign(t *testing.T) {
	g := monolith(1, 2)
	g.Nodes[1].Capacity, g.Nodes[1].LatencyMs = 700, 32
	g.Nodes[2].Capacity, g.Nodes[2].LatencyMs = 900, 24
	rows := loadTest(g, []float64{100, 300, 500, 700, 800, 850, 1000}, 60, 1)
	g.Nodes[1].Capacity, g.Nodes[1].LatencyMs = 300, 20 // 600 req/s: less than was served
	g.Nodes[2].Capacity, g.Nodes[2].LatencyMs = 500, 15
	f, err := FitTo(g, "db", false, rows)
	if err != nil {
		t.Fatal(err)
	}
	near(t, "database capacity", settingOf(f, "db", "capacity", 0), 900, 0.07)
	if app := settingOf(f, "app", "capacity", 0); app < 500 {
		t.Errorf("the app served 900 req/s on two replicas, so it needs more than %v each", app)
	}
	near(t, "base latencies in all", settingOf(f, "app", "latencyMs", 0)+settingOf(f, "db", "latencyMs", 0), 56, 0.07)
	if f.LatencyOff > 0.1 {
		t.Errorf("expected latency is %.0f%% off", f.LatencyOff*100)
	}
}

func TestFitLooksPastTheFullComponent(t *testing.T) {
	// The app starts out taking 300 req/s, which must not hide that the database saw 546.
	none, some := 0.0, 0.09
	f, err := FitTo(monolith(1, 1), "app", false, []Measurement{{RPS: 100, LatencyMs: 62, P99Ms: 240, ErrorRate: &none},
		{RPS: 300, LatencyMs: 64, P99Ms: 250, ErrorRate: &none}, {RPS: 500, LatencyMs: 90, P99Ms: 360, ErrorRate: &none}, {RPS: 600, LatencyMs: 1100, P99Ms: 1700, ErrorRate: &some}})
	if err != nil {
		t.Fatal(err)
	}
	near(t, "app capacity", settingOf(f, "app", "capacity", 0), 546, 0.03)
	if db := settingOf(f, "db", "capacity", 500); db < 700 {
		t.Errorf("the database had room at 546 req/s, so it takes more than %v", db)
	}
	if f.LatencyOff > 0.15 { // these figures are made up, so no settings match them exactly
		t.Errorf("expected latency is %.0f%% off", f.LatencyOff*100)
	}
}

func TestFitSaysWhatMeasurementsCannotShow(t *testing.T) {
	g := monolith(1, 1)
	rows := []Measurement{{RPS: 20, LatencyMs: 40}, {RPS: 50, LatencyMs: 40}, {RPS: 100, LatencyMs: 40.5}}
	f, err := FitTo(g, "db", true, rows)
	if err != nil {
		t.Fatal(err)
	}
	if f.CapacityHigh != 0 || f.CapacityLow < 95 || f.CapacityLow > 400 {
		t.Errorf("flat latency up to 100 req/s only shows that it takes at least that, got %v..%v", f.CapacityLow, f.CapacityHigh)
	}
	if c := settingOf(f, "db", "capacity", 500); c != 500 {
		t.Errorf("nothing contradicts 500 req/s, but it changed to %v", c)
	}
	near(t, "latency", settingOf(f, "db", "latencyMs", 0), 40, 0.02)
}

func TestFitRejectsBadInput(t *testing.T) {
	good := []Measurement{{RPS: 10, LatencyMs: 5}, {RPS: 20, LatencyMs: 6}}
	two := 2.0
	for name, bad := range map[string]struct {
		id   string
		rows []Measurement
	}{
		"users":        {"u", good},
		"unknown":      {"nope", good},
		"one row":      {"db", good[:1]},
		"no latency":   {"db", []Measurement{{RPS: 10}, {RPS: 20}}},
		"no traffic":   {"db", []Measurement{{LatencyMs: 5}, {RPS: 20, LatencyMs: 5}}},
		"not a number": {"db", []Measurement{{RPS: math.NaN(), LatencyMs: 5}, {RPS: 20, LatencyMs: 5}}},
		"failures":     {"db", []Measurement{{RPS: 10, LatencyMs: 5, ErrorRate: &two}, {RPS: 20, LatencyMs: 5}}},
		"too many":     {"db", make([]Measurement, MaxMeasurements+1)},
	} {
		if _, err := FitTo(monolith(1, 1), bad.id, true, bad.rows); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
	for _, rows := range [][]Measurement{ // odd, but not refused
		{{RPS: 1e6, LatencyMs: 1e7}, {RPS: 1e-6, LatencyMs: 1e-6}},
		{{RPS: 10, LatencyMs: 900}, {RPS: 1000, LatencyMs: 1}, {RPS: 500, P99Ms: 3}},
	} {
		f, err := FitTo(monolith(1, 1), "db", false, rows)
		if err != nil {
			t.Fatal(err)
		}
		g := monolith(1, 1)
		for _, s := range f.Settings {
			for i := range g.Nodes {
				if g.Nodes[i].ID != s.Node {
					continue
				}
				switch s.Field {
				case "capacity":
					g.Nodes[i].Capacity = s.Value
				case "latencyMs":
					g.Nodes[i].LatencyMs = s.Value
				case "maxBacklog":
					g.Nodes[i].MaxBacklog = s.Value
				}
			}
		}
		if err := g.Validate(); err != nil {
			t.Errorf("the result isn't a valid design: %v", err)
		}
	}
}
