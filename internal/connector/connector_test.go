package connector

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yashwant-yarra/Headroom/internal/ai"
)

// monolith was packed by the web app's lz-string: users -> app (300 rps) -> db, 200 rps.
const monolith = "N4IgdiBcDa0grgZwKYCdEgDSgJYBMoQsQBrHMAyEAYwBsdkwAXY2gQwCNlbCBVFdMVQAHDJABMABkkBfTJMwAOSQF1McNsOFZclIplLk9AgG5pWnboQCCWgAQBlNGdTFqmttRxMAnlADM0gbsTIzUPgCyYlJy4gAsCspqcHgcOiD4hMRkFIR4bEycbCgWXDxUACIFRSUG7sKe3n6QAKxBICFhkWIAjC1yccpKqmogyFCwCAIYBpraySBzxKkgKqOuEtIyQA"

func TestDecodeReadsWebLinksAndRoundTrips(t *testing.T) {
	for _, link := range []string{monolith, "#d=" + monolith, "https://example.run.app/#d=" + monolith} {
		d, err := Decode(link)
		if err != nil {
			t.Fatalf("%q: %v", link[:20], err)
		}
		if len(d.Nodes) != 3 || len(d.Edges) != 2 || d.RPS != 200 || d.Nodes[1].Params.Capacity != 300 || d.Nodes[1].X != 240 {
			t.Fatalf("decoded %+v", d)
		}
	}
	d, _ := Decode(monolith)
	v, err := d.Encode()
	if err != nil {
		t.Fatal(err)
	}
	again, err := Decode(v)
	if err != nil || len(again.Nodes) != 3 || again.Nodes[2].Params.LatencyMs != 15 {
		t.Fatalf("round trip: %+v %v", again, err)
	}
	if _, err := Decode("not a link"); err == nil {
		t.Fatal("garbage should not decode")
	}
}

func TestApplyMirrorsWebRules(t *testing.T) {
	d, _ := Decode(monolith)
	fixed, skipped := d.Apply([]ai.Change{
		{Op: "set_param", NodeID: "app", Field: "replicas", Value: 3.4},
		{Op: "insert_between", Kind: "cache", Label: "Redis", From: "app", To: "db"},
		{Op: "set_param", NodeID: "ghost", Field: "replicas", Value: 2},  // no such node
		{Op: "insert_between", Kind: "client", From: "users", To: "app"}, // clients can't be inserted
		{Op: "insert_between", Kind: "cache", From: "users", To: "db"},   // no such edge
	})
	if skipped != 3 {
		t.Fatalf("skipped %d, want 3", skipped)
	}
	if fixed.Nodes[1].Params.Replicas != 3 {
		t.Fatalf("replicas %d", fixed.Nodes[1].Params.Replicas)
	}
	c := fixed.Nodes[3]
	if c.ID != "cache" || c.Params.Label != "Redis" || c.X != 360 || c.Y != 190 {
		t.Fatalf("inserted %+v", c)
	}
	if want := [][2]string{{"users", "app"}, {"app", "cache"}, {"cache", "db"}}; len(fixed.Edges) != 3 || fixed.Edges[1] != want[1] || fixed.Edges[2] != want[2] {
		t.Fatalf("edges %v", fixed.Edges)
	}
	if len(d.Edges) != 2 || d.Nodes[1].Params.Replicas != 0 {
		t.Fatal("Apply changed the original design")
	}
}

func TestToolsOverMCP(t *testing.T) {
	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	if _, err := NewServer("https://headroom.test").Connect(ctx, st, nil); err != nil {
		t.Fatal(err)
	}
	cs, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	if !strings.Contains(cs.InitializeResult().Instructions, "maxBacklog") {
		t.Fatal("instructions should carry the simulator rules")
	}

	call := func(name string, args any, out any) {
		t.Helper()
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("%s: %v %+v", name, err, res)
		}
		b, _ := json.Marshal(res.StructuredContent)
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatal(err)
		}
	}

	var test TestOut
	call("run_load_test", map[string]any{"link": monolith}, &test)
	if test.Report.FirstSaturated != "app" || test.Report.Profile.PeakRPS != 600 {
		t.Fatalf("report %+v", test.Report.Profile)
	}

	var fix FixOut
	call("apply_fixes", map[string]any{"link": monolith, "changes": []ai.Change{{Op: "set_param", NodeID: "app", Field: "replicas", Value: 3}}}, &fix)
	if !strings.HasPrefix(fix.Link, "https://headroom.test/#d=") || fix.Before.BreakingRPS == 0 || fix.After.Profile.PeakRPS != 600 {
		t.Fatalf("fix %+v", fix)
	}
	// The app now serves 900 rps, so the database (500) is what tops out.
	if fix.After.FirstSaturated != "db" {
		t.Fatalf("after: first saturated %q", fix.After.FirstSaturated)
	}
	if d, err := Decode(fix.Link); err != nil || d.Nodes[1].Params.Replicas != 3 {
		t.Fatalf("returned link: %v", err)
	}

	res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "run_load_test", Arguments: map[string]any{"link": "nope"}})
	if err != nil || !res.IsError {
		t.Fatalf("bad link should be a tool error: %v %+v", err, res)
	}
}
