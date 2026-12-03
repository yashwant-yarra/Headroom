// Package connector exposes the simulator as an MCP server, so people can use
// it from Claude or ChatGPT on their own subscription. Designs travel inside
// Headroom share links, so nothing is stored.
package connector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"

	lzstring "github.com/daku10/go-lz-string"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yashwant-yarra/Headroom/engine"
	"github.com/yashwant-yarra/Headroom/internal/ai"
)

const maxLink = 16 << 10

// Design mirrors the web app's packed share-link form: [id, params, x, y] and [from, to].
type Design struct {
	Nodes []PNode
	Edges [][2]string
	RPS   float64
}

type PNode struct {
	ID     string
	Params engine.Node
	X, Y   float64
}

type packed struct {
	N [][4]json.RawMessage `json:"n"`
	E [][2]string          `json:"e"`
	R float64              `json:"r"`
}

// Decode reads a full share link, a "#d=..." fragment, or the bare value.
func Decode(link string) (Design, error) {
	link = strings.TrimSpace(link)
	if len(link) > maxLink {
		return Design{}, errors.New("link is too long")
	}
	v := link
	if i := strings.Index(link, "#"); i >= 0 {
		v = link[i+1:]
	}
	if q, err := url.ParseQuery(v); err == nil && q.Get("d") != "" {
		v = q.Get("d")
	}
	raw, err := lzstring.DecompressFromEncodedURIComponent(v)
	if err != nil || raw == "" {
		return Design{}, errors.New("that isn't a Headroom share link: copy it with the Share button")
	}
	var p packed
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		return Design{}, errors.New("that share link is damaged: copy it again with the Share button")
	}
	d := Design{Edges: p.E, RPS: p.R}
	for _, n := range p.N {
		var pn PNode
		if json.Unmarshal(n[0], &pn.ID) != nil || json.Unmarshal(n[1], &pn.Params) != nil ||
			json.Unmarshal(n[2], &pn.X) != nil || json.Unmarshal(n[3], &pn.Y) != nil {
			return Design{}, errors.New("that share link is damaged: copy it again with the Share button")
		}
		d.Nodes = append(d.Nodes, pn)
	}
	return d, d.Graph().Validate()
}

// Encode returns the "d" value the web app reads from #d=.
func (d Design) Encode() (string, error) {
	p := packed{E: d.Edges, R: d.RPS}
	if p.E == nil {
		p.E = [][2]string{}
	}
	for _, n := range d.Nodes {
		params := n.Params
		params.ID = ""
		var row [4]json.RawMessage
		row[0], _ = json.Marshal(n.ID)
		row[1], _ = json.Marshal(params)
		row[2], _ = json.Marshal(math.Round(n.X))
		row[3], _ = json.Marshal(math.Round(n.Y))
		p.N = append(p.N, row)
	}
	b, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	return lzstring.CompressToEncodedURIComponent(string(b))
}

// Graph matches the web app's toGraph: clients get equal weight and the
// profile sets the total traffic.
func (d Design) Graph() engine.Graph {
	var g engine.Graph
	for _, n := range d.Nodes {
		p := n.Params
		p.ID = n.ID
		if p.Kind == engine.Client {
			p.RPS = 1
		}
		g.Nodes = append(g.Nodes, p)
	}
	for _, e := range d.Edges {
		g.Edges = append(g.Edges, engine.Edge{From: e[0], To: e[1]})
	}
	return g
}

// Apply mirrors applyChanges in web/src/design.ts, skipping changes that don't fit.
func (d Design) Apply(changes []ai.Change) (Design, int) {
	nodes := append([]PNode(nil), d.Nodes...)
	edges := append([][2]string(nil), d.Edges...)
	find := func(id string) int {
		for i, n := range nodes {
			if n.ID == id {
				return i
			}
		}
		return -1
	}
	skipped := 0
	for _, c := range changes {
		switch c.Op {
		case "set_param":
			i := find(c.NodeID)
			v := c.Value
			if i < 0 || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
				skipped++
				continue
			}
			p := &nodes[i].Params
			switch c.Field {
			case "capacity":
				p.Capacity = v
			case "replicas":
				p.Replicas = max(1, int(math.Round(v)))
			case "latencyMs":
				p.LatencyMs = v
			case "hitRate":
				p.HitRate = min(1, v)
			case "maxBacklog":
				p.MaxBacklog = v
			default:
				skipped++
			}
		case "insert_between":
			from, to := find(c.From), find(c.To)
			def, ok := engine.Catalog[engine.Kind(c.Kind)]
			ei := -1
			for i, e := range edges {
				if e[0] == c.From && e[1] == c.To {
					ei = i
				}
			}
			if from < 0 || to < 0 || !ok || c.Kind == string(engine.Client) || ei < 0 {
				skipped++
				continue
			}
			id := c.Kind
			for i := 2; find(id) >= 0; i++ {
				id = fmt.Sprintf("%s-%d", c.Kind, i)
			}
			if c.Label != "" {
				def.Label = c.Label[:min(len(c.Label), 64)]
			}
			nodes = append(nodes, PNode{ID: id, Params: def,
				X: (nodes[from].X + nodes[to].X) / 2, Y: (nodes[from].Y+nodes[to].Y)/2 + 110})
			edges = append(edges[:ei:ei], edges[ei+1:]...)
			edges = append(edges, [2]string{c.From, id}, [2]string{id, c.To})
		default:
			skipped++
		}
	}
	return Design{Nodes: nodes, Edges: edges, RPS: d.RPS}, skipped
}

const instructions = `Headroom is a system design load simulator. People draw a design, press Share, and give you the link.
Call run_load_test with the link to see where the design tops out. To try a fix, call apply_fixes: it re-runs the same test and returns a new link that opens the fixed design.
Explain what broke in plain sentences grounded in the numbers, then share the new link so the person can open the fix.

` + ai.Rules + `
Size each fix so the bottleneck stays under 85% utilization at the peak traffic tested, and check it does not just move the bottleneck to the next node.`

type ProfileIn struct {
	Type      string  `json:"type,omitempty" jsonschema:"ramp (default), spike, or soak"`
	PeakRPS   float64 `json:"peakRps,omitempty" jsonschema:"total requests per second at the peak; default 3x the design's traffic"`
	DurationS float64 `json:"durationS,omitempty" jsonschema:"seconds to simulate, up to 600; default 60"`
}

type TestIn struct {
	Link    string     `json:"link" jsonschema:"a Headroom share link"`
	Profile *ProfileIn `json:"profile,omitempty" jsonschema:"traffic to run; omit for a ramp to 3x the design's traffic"`
}

type TestOut struct {
	Design engine.Graph  `json:"design"`
	RPS    float64       `json:"rps" jsonschema:"traffic the design was drawn with"`
	Report engine.Report `json:"report"`
}

type FixIn struct {
	Link    string      `json:"link" jsonschema:"the Headroom share link to change"`
	Changes []ai.Change `json:"changes" jsonschema:"op set_param: nodeId, field (capacity, replicas, latencyMs, hitRate or maxBacklog), value. op insert_between: kind (loadbalancer, gateway, ratelimiter, server, cache, cdn, queue, database, search or storage), label, from, to of an existing edge. Fill unused fields with empty strings or 0."`
	Profile *ProfileIn  `json:"profile,omitempty" jsonschema:"the same traffic you tested before; omit for the default ramp"`
}

type FixOut struct {
	Link    string        `json:"link" jsonschema:"opens the fixed design in Headroom"`
	Skipped int           `json:"skipped" jsonschema:"changes that did not fit the design and were ignored"`
	Design  engine.Graph  `json:"design"`
	Before  engine.Report `json:"before"`
	After   engine.Report `json:"after"`
}

func profile(p *ProfileIn, designRPS float64) engine.Profile {
	out := engine.Profile{Type: "ramp", PeakRPS: max(10, 3*designRPS), DurationS: 60}
	if p != nil {
		if p.Type != "" {
			out.Type = p.Type
		}
		if p.PeakRPS > 0 {
			out.PeakRPS = p.PeakRPS
		}
		if p.DurationS > 0 {
			out.DurationS = p.DurationS
		}
	}
	if out.Type != "ramp" {
		out.StartRPS = designRPS
	}
	return out
}

func run(d Design, p *ProfileIn) (engine.Report, error) {
	rep, err := engine.Run(d.Graph(), profile(p, d.RPS))
	if err != nil {
		return engine.Report{}, err
	}
	return *ai.TrimReport(&rep), nil
}

// NewServer builds the MCP server. origin is the site address used in returned links.
func NewServer(origin string) *mcp.Server {
	s := mcp.NewServer(&mcp.Implementation{Name: "headroom", Version: "1.0.0"}, &mcp.ServerOptions{Instructions: instructions})
	mcp.AddTool(s, &mcp.Tool{
		Name:        "run_load_test",
		Description: "Load-test a Headroom design from its share link. Returns the design and a report: where it tops out, which component maxes out first, and when requests start failing.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in TestIn) (*mcp.CallToolResult, TestOut, error) {
		d, err := Decode(in.Link)
		if err != nil {
			return nil, TestOut{}, err
		}
		rep, err := run(d, in.Profile)
		return nil, TestOut{Design: d.Graph(), RPS: d.RPS, Report: rep}, err
	})
	mcp.AddTool(s, &mcp.Tool{
		Name:        "apply_fixes",
		Description: "Apply changes to a Headroom design, re-run the load test, and return a link that opens the fixed design, with the report before and after.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in FixIn) (*mcp.CallToolResult, FixOut, error) {
		d, err := Decode(in.Link)
		if err != nil {
			return nil, FixOut{}, err
		}
		before, err := run(d, in.Profile)
		if err != nil {
			return nil, FixOut{}, err
		}
		fixed, skipped := d.Apply(in.Changes)
		if err := fixed.Graph().Validate(); err != nil {
			return nil, FixOut{}, fmt.Errorf("those changes make the design invalid: %w", err)
		}
		after, err := run(fixed, in.Profile)
		if err != nil {
			return nil, FixOut{}, err
		}
		v, err := fixed.Encode()
		if err != nil {
			return nil, FixOut{}, err
		}
		return nil, FixOut{Link: origin + "/#d=" + v, Skipped: skipped, Design: fixed.Graph(), Before: before, After: after}, nil
	})
	return s
}

// Handler serves MCP over stateless streamable HTTP, so any Cloud Run instance can answer.
func Handler() http.Handler {
	return mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		scheme := "https"
		if r.TLS == nil && r.Header.Get("X-Forwarded-Proto") != "https" && (strings.HasPrefix(r.Host, "localhost") || strings.HasPrefix(r.Host, "127.0.0.1")) {
			scheme = "http"
		}
		return NewServer(scheme + "://" + r.Host)
	}, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}
