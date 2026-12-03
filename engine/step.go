package engine

import "math"

type NodeState struct {
	In        float64 `json:"in"`        // rps arriving
	Out       float64 `json:"out"`       // rps served
	Util      float64 `json:"util"`      // In / capacity; >1 means overloaded
	Backlog   float64 `json:"backlog"`   // requests waiting
	Dropped   float64 `json:"dropped"`   // rps rejected because the backlog is full
	LatencyMs float64 `json:"latencyMs"` // this node's own latency incl. waiting
}

type State struct {
	T          float64              `json:"t"`
	ClientRPS  float64              `json:"clientRps"`
	Throughput float64              `json:"throughput"` // rps that completed without a drop
	ErrorRate  float64              `json:"errorRate"`  // 0..1
	LatencyMs  float64              `json:"latencyMs"`  // average end-to-end
	Nodes      map[string]NodeState `json:"nodes"`
	EdgeFlow   []float64            `json:"edgeFlow"` // rps per graph edge, same order as Graph.Edges
}

const (
	maxSlowdown = 20.0 // latency multiplier cap at saturation
	minIdle     = 1 / maxSlowdown
)

// Sim holds a validated graph and its running state.
type Sim struct {
	g       Graph
	order   []int
	outEdge [][]int // node index -> edge indexes leaving it
	inEdge  [][]int
	baseRPS []float64 // client RPS as designed
	scale   float64   // multiplier on client RPS
	backlog []float64
	t       float64
}

func New(g Graph) (*Sim, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	order, _ := topoOrder(g)
	idx := map[string]int{}
	for i, n := range g.Nodes {
		idx[n.ID] = i
	}
	s := &Sim{g: g, order: order, scale: 1,
		outEdge: make([][]int, len(g.Nodes)), inEdge: make([][]int, len(g.Nodes)),
		baseRPS: make([]float64, len(g.Nodes)), backlog: make([]float64, len(g.Nodes))}
	for ei, e := range g.Edges {
		s.outEdge[idx[e.From]] = append(s.outEdge[idx[e.From]], ei)
		s.inEdge[idx[e.To]] = append(s.inEdge[idx[e.To]], ei)
	}
	for i, n := range g.Nodes {
		if n.Kind == Client {
			s.baseRPS[i] = n.RPS
		}
	}
	return s, nil
}

// DesignedRPS is the total client RPS in the graph as drawn.
func (s *Sim) DesignedRPS() float64 {
	var t float64
	for _, r := range s.baseRPS {
		t += r
	}
	return t
}

// SetTotalRPS scales every client so the total equals rps, keeping their ratios.
func (s *Sim) SetTotalRPS(rps float64) {
	if d := s.DesignedRPS(); d > 0 {
		s.scale = rps / d
		return
	}
	// No client has traffic: spread evenly.
	var clients int
	for _, n := range s.g.Nodes {
		if n.Kind == Client {
			clients++
		}
	}
	for i, n := range s.g.Nodes {
		if n.Kind == Client && clients > 0 {
			s.baseRPS[i] = 1
		}
	}
	if clients > 0 {
		s.scale = rps / float64(clients)
	}
}

func capacity(n Node) float64 {
	if n.Kind == Client {
		return math.Inf(1)
	}
	r := n.Replicas
	if r < 1 {
		r = 1
	}
	return n.Capacity * float64(r)
}

// Step advances the simulation by dt seconds.
func (s *Sim) Step(dt float64) State {
	s.t += dt
	nodes := s.g.Nodes
	in := make([]float64, len(nodes))
	edge := make([]float64, len(s.g.Edges))
	ns := make([]NodeState, len(nodes))
	var clientRPS, dropped float64

	for _, i := range s.order {
		n := nodes[i]
		for _, ei := range s.inEdge[i] {
			in[i] += edge[ei]
		}
		if n.Kind == Client {
			in[i] = s.baseRPS[i] * s.scale
			clientRPS += in[i]
		}
		mu := capacity(n)
		served := in[i]
		var drop float64
		if n.Kind != Client {
			maxBL := n.MaxBacklog
			if maxBL <= 0 {
				maxBL = mu // one second of buffer
			}
			served = math.Min(in[i]+s.backlog[i]/dt, mu)
			s.backlog[i] += (in[i] - served) * dt
			if s.backlog[i] > maxBL {
				drop = (s.backlog[i] - maxBL) / dt
				s.backlog[i] = maxBL
			}
			if s.backlog[i] < 1e-9 {
				s.backlog[i] = 0
			}
		}
		dropped += drop

		util := 0.0
		lat := 0.0
		if n.Kind != Client {
			util = in[i] / mu
			lat = n.LatencyMs/math.Max(1-math.Min(util, 1), minIdle) + s.backlog[i]/mu*1000
		}
		ns[i] = NodeState{In: in[i], Out: served, Util: util, Backlog: s.backlog[i], Dropped: drop, LatencyMs: lat}

		forward := served
		if n.Kind == Cache {
			forward = served * (1 - n.HitRate)
		}
		outs := s.outEdge[i]
		for _, ei := range outs {
			if splits(n.Kind) {
				edge[ei] = forward / float64(len(outs))
			} else {
				edge[ei] = forward
			}
		}
	}

	// End-to-end latency, bottom-up: a node's path latency is its own plus what it waits on downstream.
	path := make([]float64, len(nodes))
	idx := map[string]int{}
	for i, n := range nodes {
		idx[n.ID] = i
	}
	for k := len(s.order) - 1; k >= 0; k-- {
		i := s.order[k]
		n := nodes[i]
		var down float64
		for _, ei := range s.outEdge[i] {
			down += path[idx[s.g.Edges[ei].To]]
		}
		if outs := len(s.outEdge[i]); outs > 0 && splits(n.Kind) {
			down /= float64(outs) // a request takes one route
		}
		if n.Kind == Cache {
			down *= 1 - n.HitRate
		}
		path[i] = ns[i].LatencyMs + down
	}

	st := State{T: s.t, ClientRPS: clientRPS, Nodes: make(map[string]NodeState, len(nodes)), EdgeFlow: edge}
	var latSum float64
	for i, n := range nodes {
		st.Nodes[n.ID] = ns[i]
		if n.Kind == Client {
			latSum += path[i] * in[i]
		}
	}
	if clientRPS > 0 {
		// shortcut: one request fanning out to several dependencies can drop more than once; capped at 100%.
		st.ErrorRate = math.Min(dropped/clientRPS, 1)
		st.LatencyMs = latSum / clientRPS
	}
	st.Throughput = clientRPS * (1 - st.ErrorRate)
	return st
}
