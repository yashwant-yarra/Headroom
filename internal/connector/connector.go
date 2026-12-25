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
	"slices"
	"strings"

	lzstring "github.com/daku10/go-lz-string"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yashwant-yarra/Headroom/engine"
	"github.com/yashwant-yarra/Headroom/internal/ai"
)

const (
	maxLink   = 16 << 10
	maxDesign = 256 << 10 // decompressed characters; the web API takes designs up to the same size
)

// Design mirrors the web app's packed share-link form: [id, params, x, y] and [from, to].
type Design struct {
	Nodes        []PNode
	Edges        [][2]string
	RPS          float64
	RequestTypes []engine.RequestType
	placements   []edgePlacement
	latencies    []edgeLatency
	slo          json.RawMessage // the web app's load-test targets, carried as is
}

type edgeLatency struct {
	From string  `json:"from"`
	To   string  `json:"to"`
	Ms   float64 `json:"ms"`
}

type edgePlacement struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Bottom bool   `json:"bottom,omitempty"`
	Top    bool   `json:"top,omitempty"`
}

type PNode struct {
	ID     string
	Params engine.Node
	Raw    json.RawMessage // a group box's params, kept as drawn: layout only, never simulated
	X, Y   float64
}

const group = "group"

func (n PNode) isGroup() bool { return n.Params.Kind == group }

type packed struct {
	N [][4]json.RawMessage `json:"n"`
	E [][2]string          `json:"e"`
	R float64              `json:"r"`
	Q []engine.RequestType `json:"q,omitempty"`
	H []edgePlacement      `json:"h,omitempty"`
	L []edgeLatency        `json:"l,omitempty"`
	O json.RawMessage      `json:"o,omitempty"`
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
	if expandedSize(v, maxDesign) > maxDesign {
		return Design{}, errors.New("that design is too large")
	}
	raw, err := lzstring.DecompressFromEncodedURIComponent(v)
	if err != nil || raw == "" {
		return Design{}, errors.New("that isn't a Headroom share link: copy it with the Share button")
	}
	var p packed
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		return Design{}, errors.New("that share link is damaged: copy it again with the Share button")
	}
	if len(p.E) > engine.MaxEdges || len(p.L) > len(p.E) { // before Graph matches them up
		return Design{}, fmt.Errorf("share link has too many connections (max %d)", engine.MaxEdges)
	}
	if p.R < 0 || p.R > 1e6 {
		return Design{}, errors.New("share link traffic must be 0..1e6 requests per second")
	}
	d := Design{Edges: p.E, RPS: p.R, RequestTypes: p.Q, placements: p.H, latencies: p.L, slo: p.O}
	ids := make(map[string]bool, len(p.N))
	for _, n := range p.N {
		var pn PNode
		if json.Unmarshal(n[0], &pn.ID) != nil || json.Unmarshal(n[1], &pn.Params) != nil ||
			json.Unmarshal(n[2], &pn.X) != nil || json.Unmarshal(n[3], &pn.Y) != nil {
			return Design{}, errors.New("that share link is damaged: copy it again with the Share button")
		}
		if pn.ID == "" || ids[pn.ID] {
			return Design{}, errors.New("share link contains a missing or duplicate node ID")
		}
		ids[pn.ID] = true
		if pn.isGroup() {
			pn.Raw = n[1]
		}
		d.Nodes = append(d.Nodes, pn)
	}
	return d, d.Graph().Validate()
}

const linkAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$"

// expandedSize returns how many characters v decompresses to, without decompressing it:
// a 16 KB link can expand to over 30 MB and take far more memory on the way. It follows
// the LZ stream keeping only each phrase's length, and stops once the total passes limit.
func expandedSize(v string, limit int) int {
	v = strings.ReplaceAll(v, " ", "+") // as the decompressor does
	pos := 0                            // in bits, 6 per character
	read := func(n int) (x int) {
		for i := range n {
			if pos/6 < len(v) {
				x |= max(0, strings.IndexByte(linkAlphabet, v[pos/6])) >> (5 - pos%6) & 1 << i
			}
			pos++
		}
		return x
	}
	first := read(2)
	if first == 2 { // end marker
		return 0
	}
	if first < 2 {
		read(8 << first)
	}
	phrases := []int{1, 1, 1, 1} // length by code; 0-2 are markers
	width, room := 3, 4          // bits per code, and codes left before it grows
	grow := func() {
		if room == 0 {
			room = 1 << width
			width++
		}
	}
	total, last := 1, 1
	for total <= limit && pos < 6*len(v) {
		code := read(width)
		if code == 2 {
			break
		}
		if code < 2 { // a new character, 8 or 16 bits
			read(8 << code)
			code = len(phrases)
			phrases = append(phrases, 1)
			room--
		}
		grow()
		if code > len(phrases) { // damaged: the decompressor reports it
			break
		}
		size := last + 1 // a code one past the end repeats the last phrase plus its first character
		if code < len(phrases) {
			size = phrases[code]
		}
		phrases = append(phrases, last+1)
		room--
		grow()
		total += size
		last = size
	}
	return total
}

// Encode returns the "d" value the web app reads from #d=.
func (d Design) Encode() (string, error) {
	p := packed{E: d.Edges, R: d.RPS, Q: d.RequestTypes, H: d.placements, L: d.latencies, O: d.slo}
	if p.E == nil {
		p.E = [][2]string{}
	}
	for _, n := range d.Nodes {
		params := n.Params
		params.ID = ""
		var row [4]json.RawMessage
		row[0], _ = json.Marshal(n.ID)
		row[1], _ = json.Marshal(params)
		if n.Raw != nil {
			row[1] = n.Raw
		}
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

// Graph matches the web app's toGraph: the profile sets total traffic and
// all clients send the same request mix.
func (d Design) Graph() engine.Graph {
	g := engine.Graph{RequestTypes: d.RequestTypes}
	for _, n := range d.Nodes {
		if n.isGroup() {
			continue
		}
		p := n.Params
		p.ID = n.ID
		if p.Kind == engine.Client {
			p.RPS = 1
		}
		g.Nodes = append(g.Nodes, p)
	}
	for _, e := range d.Edges {
		edge := engine.Edge{From: e[0], To: e[1]}
		for _, l := range d.latencies {
			if l.From == e[0] && l.To == e[1] {
				edge.LatencyMs = l.Ms
			}
		}
		g.Edges = append(g.Edges, edge)
	}
	return g
}

// Apply mirrors applyChanges in web/src/design.ts, skipping changes that don't fit.
func (d Design) Apply(changes []ai.Change) (Design, int) {
	nodes := append([]PNode(nil), d.Nodes...)
	edges := append([][2]string(nil), d.Edges...)
	placements := slices.Clone(d.placements)
	latencies := slices.Clone(d.latencies)
	requests := slices.Clone(d.RequestTypes)
	for i := range requests {
		requests[i].Routes = slices.Clone(requests[i].Routes)
		requests[i].QueueRoutes = slices.Clone(requests[i].QueueRoutes)
	}
	nodeCount := len(nodes)
	for _, n := range nodes {
		if n.isGroup() {
			nodeCount--
		}
	}
	find := func(id string) int {
		return slices.IndexFunc(nodes, func(n PNode) bool { return n.ID == id })
	}
	skipped := 0
	for _, c := range changes {
		switch c.Op {
		case "set_param":
			i := find(c.NodeID)
			v := c.Value
			if i < 0 || nodes[i].isGroup() || nodes[i].Params.Kind == engine.Client || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
				skipped++
				continue
			}
			original := nodes[i].Params
			p := original
			switch c.Field {
			case "capacity":
				p.Capacity = v
			case "replicas":
				if math.Round(v) > 1000 {
					skipped++
					continue
				}
				p.Replicas = max(1, int(math.Round(v)))
			case "latencyMs":
				p.LatencyMs = v
			case "hitRate":
				p.HitRate = min(1, v)
			case "maxBacklog":
				p.MaxBacklog = v
			case "maxReplicas":
				p.MaxReplicas = int(math.Round(min(v, 1001)))
			case "retries":
				p.Retries = int(math.Round(min(v, 11)))
			case "timeoutMs":
				p.TimeoutMs = v
			case "breakerThreshold":
				p.BreakerThreshold = v
			case "readReplicas":
				p.ReadReplicas = int(math.Round(min(v, 101)))
			case "shards":
				p.Shards = int(math.Round(min(v, 1001)))
			case "maxConcurrent":
				p.MaxConcurrent = int(math.Round(min(v, 1e6+1)))
			default:
				skipped++
				continue
			}
			p.ID = nodes[i].ID
			if err := (engine.Graph{Nodes: []engine.Node{p}}).Validate(); err != nil {
				skipped++
				continue
			}
			p.ID = original.ID
			nodes[i].Params = p
		case "insert_between":
			from, to := find(c.From), find(c.To)
			def, ok := engine.Catalog[engine.Kind(c.Kind)]
			ei := slices.Index(edges, [2]string{c.From, c.To})
			if from < 0 || to < 0 || nodes[from].isGroup() || nodes[to].isGroup() || !ok || c.Kind == string(engine.Client) || ei < 0 ||
				nodeCount >= engine.MaxNodes || len(edges) >= engine.MaxEdges {
				skipped++
				continue
			}
			id := c.Kind
			for i := 2; find(id) >= 0; i++ {
				id = fmt.Sprintf("%s-%d", c.Kind, i)
			}
			if c.Label != "" {
				label := []rune(c.Label)
				def.Label = string(label[:min(len(label), 64)])
			}
			nodes = append(nodes, PNode{ID: id, Params: def,
				X: (nodes[from].X + nodes[to].X) / 2, Y: (nodes[from].Y+nodes[to].Y)/2 + 110})
			nodeCount++
			edges = slices.Delete(edges, ei, ei+1)
			edges = append(edges, [2]string{c.From, id}, [2]string{id, c.To})
			if pi := slices.IndexFunc(placements, func(p edgePlacement) bool {
				return p.From == c.From && p.To == c.To
			}); pi >= 0 {
				p := placements[pi]
				placements = slices.Delete(placements, pi, pi+1)
				if p.Bottom {
					placements = append(placements, edgePlacement{From: c.From, To: id, Bottom: true})
				}
				if p.Top {
					placements = append(placements, edgePlacement{From: id, To: c.To, Top: true})
				}
			}
			for li := range latencies {
				if latencies[li].From == c.From && latencies[li].To == c.To {
					latencies[li].To = id // the network hop stays on the caller's side
				}
			}
			for _, req := range requests {
				for _, routes := range [][]engine.Edge{req.Routes, req.QueueRoutes} {
					if ri := slices.Index(routes, engine.Edge{From: c.From, To: c.To}); ri >= 0 {
						routes[ri].To = id
					}
				}
			}
		default:
			skipped++
		}
	}
	return Design{Nodes: nodes, Edges: edges, RPS: d.RPS, RequestTypes: requests, placements: placements, latencies: latencies, slo: d.slo}, skipped
}

const instructions = `Headroom is a system design load simulator. People draw a design, press Share, and give you the link.
Call run_load_test with the link to see where the design tops out. To try a fix, call apply_fixes: it re-runs the same test and returns a new link that opens the fixed design.
Explain what broke in plain sentences grounded in the numbers, then share the new link so the person can open the fix.

` + ai.Rules + `
Size each fix so the bottleneck stays under 85% utilization at the peak traffic tested, and check it does not just move the bottleneck to the next node.`

type ProfileIn struct {
	Type      string   `json:"type,omitempty" jsonschema:"ramp (default), spike, soak, day (one day, from the design's traffic at its quietest to peakRps at its busiest and back) or custom (follow points)"`
	PeakRPS   *float64 `json:"peakRps,omitempty" jsonschema:"total requests per second at the peak; default 3x the design's traffic"`
	DurationS *float64 `json:"durationS,omitempty" jsonschema:"seconds to simulate, up to 86400; default 60, a day 86400, or as long as the custom points"`

	Points  [][2]float64    `json:"points,omitempty" jsonschema:"custom traffic: up to 1500 pairs of seconds and requests per second, in order of time and joined by straight lines"`
	Outages []engine.Outage `json:"outages,omitempty" jsonschema:"up to 10 failures during the test: node is the component's id, atS the second it starts, forS how many seconds it lasts. The component is down, unless lost (share of capacity lost, 0..1) or slower (times longer each request takes, 1..100) says it only struggles."`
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
	Changes []ai.Change `json:"changes" jsonschema:"op set_param: nodeId, field (capacity, replicas, latencyMs, hitRate, maxBacklog, maxReplicas, retries, timeoutMs, breakerThreshold, readReplicas, on databases shards, or on servers maxConcurrent), value. op insert_between: kind (loadbalancer, gateway, ratelimiter, server, cache, cdn, queue, pubsub, database, search or storage), label, from, to of an existing edge. Fill unused fields with empty strings or 0."`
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
	out := engine.Profile{Type: "ramp", PeakRPS: min(1e6, max(10, 3*designRPS)), DurationS: 60}
	if p == nil {
		return out
	}
	if p.Type != "" {
		out.Type = p.Type
	}
	if out.Type != "ramp" {
		out.StartRPS = designRPS
	}
	switch {
	case out.Type == "day":
		out.DurationS = 86400
	case out.Type == "custom" && len(p.Points) > 0:
		out.Points, out.DurationS = p.Points, max(1, p.Points[len(p.Points)-1][0])
		out.StartRPS, out.PeakRPS = p.Points[0][1], p.Points[0][1]
		for _, at := range p.Points {
			out.StartRPS, out.PeakRPS = min(out.StartRPS, at[1]), max(out.PeakRPS, at[1])
		}
	}
	if p.PeakRPS != nil && out.Type != "custom" {
		out.PeakRPS = *p.PeakRPS
	}
	if p.DurationS != nil {
		out.DurationS = *p.DurationS
	}
	out.Outages = p.Outages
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
		return nil, FixOut{Link: origin + "/system-design#d=" + url.QueryEscape(v), Skipped: skipped, Design: fixed.Graph(), Before: before, After: after}, nil
	})
	return s
}

// Handler serves MCP over stateless streamable HTTP, so any Cloud Run instance can answer.
func Handler() http.Handler {
	return mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		scheme := "https"
		host := r.Host
		if h := r.Header.Get("X-Forwarded-Host"); h != "" { // a custom domain in front of Cloud Run
			host = h
		}
		if r.TLS == nil && r.Header.Get("X-Forwarded-Proto") != "https" && (strings.HasPrefix(host, "localhost") || strings.HasPrefix(host, "127.0.0.1")) {
			scheme = "http"
		}
		return NewServer(scheme + "://" + host)
	}, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}
