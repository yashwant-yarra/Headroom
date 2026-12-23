// Package engine simulates request flow through a system design graph.
// It is pure Go with no I/O so the same code runs natively and as WASM.
package engine

import (
	"errors"
	"fmt"
	"math"
	"unicode/utf8"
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
	PubSub       Kind = "pubsub"
)

type Node struct {
	ID         string  `json:"id"`
	Kind       Kind    `json:"kind"`
	Label      string  `json:"label,omitempty"`
	Service    string  `json:"service,omitempty"`    // cloud service it stands for, e.g. "aws.sqs"; display only
	RPS        float64 `json:"rps,omitempty"`        // client: requests per second it sends
	Capacity   float64 `json:"capacity,omitempty"`   // rps one replica can serve (queue: drain rate)
	Replicas   int     `json:"replicas,omitempty"`   // 0 means 1
	LatencyMs  float64 `json:"latencyMs,omitempty"`  // service time when idle
	HitRate    float64 `json:"hitRate,omitempty"`    // cache and CDN: fraction answered without going downstream
	MaxBacklog float64 `json:"maxBacklog,omitempty"` // requests buffered before dropping; 0 means 1s of capacity

	Degraded    float64 `json:"degraded,omitempty"`    // share of capacity lost; 1 means down
	TimeoutMs   float64 `json:"timeoutMs,omitempty"`   // callers give up after this; 0 means never
	Retries     int     `json:"retries,omitempty"`     // callers retry a failed or timed-out call this many times
	MaxReplicas int     `json:"maxReplicas,omitempty"` // autoscaling ceiling; off unless above Replicas
	TargetUtil  float64 `json:"targetUtil,omitempty"`  // autoscaling target utilization; 0 means 0.7
	ScaleDelayS float64 `json:"scaleDelayS,omitempty"` // seconds over (or under) target before scaling; 0 means 30

	BreakerThreshold float64 `json:"breakerThreshold,omitempty"` // failure share that opens the circuit breaker; 0 means none
	BreakerCooldownS float64 `json:"breakerCooldownS,omitempty"` // seconds the breaker stays open; 0 means 10
	WarmupS          float64 `json:"warmupS,omitempty"`          // cache and CDN: seconds from empty to full hit rate; 0 means always warm
	ReadReplicas     int     `json:"readReplicas,omitempty"`     // database: replicas that serve reads only
	Shards           int     `json:"shards,omitempty"`           // database: parts the data is split into, each with its own replicas; 0 means 1
	HotShare         float64 `json:"hotShare,omitempty"`         // database: share of requests that go to the busiest shard; an even split unless above 1/shards
	MaxConcurrent    int     `json:"maxConcurrent,omitempty"`    // server: requests one replica holds at once, waiting on dependencies included; 0 means no limit

	PricePerMonth   *float64 `json:"pricePerMonth,omitempty"`   // USD a replica costs each month; display only, nil means list price
	PricePerMillion *float64 `json:"pricePerMillion,omitempty"` // USD per million requests; display only, nil means list price
}

type Edge struct {
	From      string  `json:"from"`
	To        string  `json:"to"`
	LatencyMs float64 `json:"latencyMs,omitempty"` // network time on this connection
}

// key identifies a connection by its ends, so routes match edges whatever their latency.
func (e Edge) key() Edge { return Edge{From: e.From, To: e.To} }

type RequestType struct {
	ID             string  `json:"id"`
	Label          string  `json:"label"`
	Weight         float64 `json:"weight"`
	Writes         bool    `json:"writes,omitempty"` // writes can't use database read replicas
	Routes         []Edge  `json:"routes,omitempty"` // outgoing edges to use at sources listed here
	QueueableShare float64 `json:"queueableShare,omitempty"`
	QueueRoutes    []Edge  `json:"queueRoutes,omitempty"` // per-component overrides of Routes for queueable requests
}

type Graph struct {
	Nodes        []Node        `json:"nodes"`
	Edges        []Edge        `json:"edges"`
	RequestTypes []RequestType `json:"requestTypes,omitempty"`
}

const (
	MaxNodes        = 100
	MaxEdges        = 300
	MaxRequestTypes = 8
)

// Validate is the trust boundary for graphs coming from browsers.
func (g Graph) Validate() error {
	if len(g.Nodes) == 0 {
		return errors.New("graph has no nodes")
	}
	if len(g.Nodes) > MaxNodes || len(g.Edges) > MaxEdges {
		return fmt.Errorf("graph too large (max %d nodes, %d edges)", MaxNodes, MaxEdges)
	}
	kinds := map[string]Kind{}
	for _, n := range g.Nodes {
		if n.ID == "" || len(n.ID) > 64 || utf8.RuneCountInString(n.Label) > 64 || len(n.Service) > 64 {
			return fmt.Errorf("node id/label missing or too long: %q", n.ID)
		}
		if _, exists := kinds[n.ID]; exists {
			return fmt.Errorf("duplicate node id %q", n.ID)
		}
		kinds[n.ID] = n.Kind
		if _, ok := Catalog[n.Kind]; !ok {
			return fmt.Errorf("node %q: unknown kind %q", n.ID, n.Kind)
		}
		for name, v := range map[string]struct{ v, max float64 }{
			"rps": {n.RPS, 1e6}, "capacity": {n.Capacity, 1e7}, "latencyMs": {n.LatencyMs, 1e4},
			"hitRate": {n.HitRate, 1}, "maxBacklog": {n.MaxBacklog, 1e7}, "replicas": {float64(n.Replicas), 1000},
			"degraded": {n.Degraded, 1}, "timeoutMs": {n.TimeoutMs, 1e5}, "retries": {float64(n.Retries), 10},
			"maxReplicas": {float64(n.MaxReplicas), 1000}, "targetUtil": {n.TargetUtil, 1}, "scaleDelayS": {n.ScaleDelayS, 600},
			"breakerThreshold": {n.BreakerThreshold, 1}, "breakerCooldownS": {n.BreakerCooldownS, 600},
			"warmupS": {n.WarmupS, 3600}, "readReplicas": {float64(n.ReadReplicas), 100},
			"shards": {float64(n.Shards), 1000}, "hotShare": {n.HotShare, 1},
			"maxConcurrent": {float64(n.MaxConcurrent), 1e6},
			"pricePerMonth": {price(n.PricePerMonth), 1e6}, "pricePerMillion": {price(n.PricePerMillion), 1e6},
		} {
			if math.IsNaN(v.v) || v.v < 0 || v.v > v.max {
				return fmt.Errorf("node %q: %s out of range [0, %g]", n.ID, name, v.max)
			}
		}
		if n.Kind != Client && n.Capacity < 1e-6 {
			return fmt.Errorf("node %q: capacity must be at least 0.000001", n.ID)
		}
	}
	seenEdges := make(map[Edge]bool, len(g.Edges))
	for _, e := range g.Edges {
		if kinds[e.From] == "" || kinds[e.To] == "" {
			return fmt.Errorf("edge %s->%s references unknown node", e.From, e.To)
		}
		if e.From == e.To {
			return fmt.Errorf("edge %s->%s is a self loop", e.From, e.To)
		}
		if kinds[e.To] == Client {
			return fmt.Errorf("edge %s->%s sends traffic to a client", e.From, e.To)
		}
		if math.IsNaN(e.LatencyMs) || e.LatencyMs < 0 || e.LatencyMs > 1e4 {
			return fmt.Errorf("edge %s->%s: latencyMs out of range [0, 10000]", e.From, e.To)
		}
		if seenEdges[e.key()] {
			return fmt.Errorf("duplicate edge %s->%s", e.From, e.To)
		}
		seenEdges[e.key()] = true
	}
	if err := validateRequestTypes(g.RequestTypes, seenEdges); err != nil {
		return err
	}
	if _, err := topoOrder(g); err != nil {
		return err
	}
	return nil
}

func validateRequestTypes(types []RequestType, edges map[Edge]bool) error {
	if len(types) > MaxRequestTypes {
		return fmt.Errorf("at most %d request types are supported", MaxRequestTypes)
	}
	ids := make(map[string]bool, len(types))
	var total float64
	for _, req := range types {
		if req.ID == "" || len(req.ID) > 64 || ids[req.ID] {
			return fmt.Errorf("request type ID is missing, too long or duplicated: %q", req.ID)
		}
		if utf8.RuneCountInString(req.Label) > 64 || math.IsNaN(req.Weight) || req.Weight < 0 || req.Weight > 1000 {
			return fmt.Errorf("request type %q needs a label of at most 64 characters and a weight from 0 to 1000", req.ID)
		}
		ids[req.ID] = true
		total += req.Weight
		if math.IsNaN(req.QueueableShare) || req.QueueableShare < 0 || req.QueueableShare > 1 {
			return fmt.Errorf("queueable share for request type %q must be 0..1", req.ID)
		}
		for _, routes := range [][]Edge{req.Routes, req.QueueRoutes} {
			if len(routes) > len(edges) {
				return fmt.Errorf("too many routes for request type %q", req.ID)
			}
			seen := make(map[Edge]bool, len(routes))
			for _, route := range routes {
				if !edges[route.key()] || seen[route.key()] {
					return fmt.Errorf("request type %q has an unknown or repeated route %s->%s", req.ID, route.From, route.To)
				}
				seen[route.key()] = true
			}
		}
	}
	if len(types) > 0 && total == 0 {
		return errors.New("at least one request type needs a positive weight")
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

func price(usd *float64) float64 {
	if usd == nil {
		return 0
	}
	return *usd
}
