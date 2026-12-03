// Package engine simulates request flow through a system design graph.
// It is pure Go with no I/O so the same code runs natively and as WASM.
package engine

import (
	"errors"
	"fmt"
	"math"
)

type Kind string

const (
	Client       Kind = "client"
	LoadBalancer Kind = "loadbalancer"
	Server       Kind = "server"
	Cache        Kind = "cache"
	Database     Kind = "database"
	Queue        Kind = "queue"
	CDN          Kind = "cdn"
	Gateway      Kind = "gateway"
	RateLimiter  Kind = "ratelimiter"
	Search       Kind = "search"
	Storage      Kind = "storage"
	External     Kind = "external"
)

type Node struct {
	ID         string  `json:"id"`
	Kind       Kind    `json:"kind"`
	Label      string  `json:"label,omitempty"`
	RPS        float64 `json:"rps,omitempty"`        // client: requests per second it sends
	Capacity   float64 `json:"capacity,omitempty"`   // rps one replica can serve (queue: drain rate)
	Replicas   int     `json:"replicas,omitempty"`   // 0 means 1
	LatencyMs  float64 `json:"latencyMs,omitempty"`  // service time when idle
	HitRate    float64 `json:"hitRate,omitempty"`    // cache and CDN: fraction answered without going downstream
	MaxBacklog float64 `json:"maxBacklog,omitempty"` // requests buffered before dropping; 0 means 1s of capacity
}

type Edge struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type Graph struct {
	Nodes []Node `json:"nodes"`
	Edges []Edge `json:"edges"`
}

const (
	maxNodes = 100
	maxEdges = 300
)

// Validate is the trust boundary for graphs coming from browsers.
func (g Graph) Validate() error {
	if len(g.Nodes) == 0 {
		return errors.New("graph has no nodes")
	}
	if len(g.Nodes) > maxNodes || len(g.Edges) > maxEdges {
		return fmt.Errorf("graph too large (max %d nodes, %d edges)", maxNodes, maxEdges)
	}
	ids := map[string]bool{}
	for _, n := range g.Nodes {
		if n.ID == "" || len(n.ID) > 64 || len(n.Label) > 64 {
			return fmt.Errorf("node id/label missing or too long: %q", n.ID)
		}
		if ids[n.ID] {
			return fmt.Errorf("duplicate node id %q", n.ID)
		}
		ids[n.ID] = true
		if _, ok := Catalog[n.Kind]; !ok {
			return fmt.Errorf("node %q: unknown kind %q", n.ID, n.Kind)
		}
		for name, v := range map[string]struct{ v, max float64 }{
			"rps": {n.RPS, 1e6}, "capacity": {n.Capacity, 1e7}, "latencyMs": {n.LatencyMs, 1e4},
			"hitRate": {n.HitRate, 1}, "maxBacklog": {n.MaxBacklog, 1e7}, "replicas": {float64(n.Replicas), 1000},
		} {
			if math.IsNaN(v.v) || v.v < 0 || v.v > v.max {
				return fmt.Errorf("node %q: %s out of range [0, %g]", n.ID, name, v.max)
			}
		}
		if n.Kind != Client && n.Capacity <= 0 {
			return fmt.Errorf("node %q: capacity must be > 0", n.ID)
		}
	}
	for _, e := range g.Edges {
		if !ids[e.From] || !ids[e.To] {
			return fmt.Errorf("edge %s->%s references unknown node", e.From, e.To)
		}
		if e.From == e.To {
			return fmt.Errorf("edge %s->%s is a self loop", e.From, e.To)
		}
	}
	if _, err := topoOrder(g); err != nil {
		return err
	}
	return nil
}

// topoOrder returns node indexes in dependency order, or an error on a cycle.
func topoOrder(g Graph) ([]int, error) {
	idx := map[string]int{}
	for i, n := range g.Nodes {
		idx[n.ID] = i
	}
	indeg := make([]int, len(g.Nodes))
	out := make([][]int, len(g.Nodes))
	for _, e := range g.Edges {
		out[idx[e.From]] = append(out[idx[e.From]], idx[e.To])
		indeg[idx[e.To]]++
	}
	var order, ready []int
	for i, d := range indeg {
		if d == 0 {
			ready = append(ready, i)
		}
	}
	for len(ready) > 0 {
		i := ready[0]
		ready = ready[1:]
		order = append(order, i)
		for _, j := range out[i] {
			if indeg[j]--; indeg[j] == 0 {
				ready = append(ready, j)
			}
		}
	}
	if len(order) != len(g.Nodes) {
		return nil, errors.New("graph has a cycle; requests must flow one way")
	}
	return order, nil
}
