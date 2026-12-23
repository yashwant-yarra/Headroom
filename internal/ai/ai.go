// Package ai asks Claude to explain a simulated bottleneck and propose fixes
// as structured changes the browser can apply to the graph.
package ai

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"

	"github.com/yashwant-yarra/Headroom/engine"
)

const model = "claude-opus-5-5"

type Input struct {
	Graph  engine.Graph   `json:"graph"`
	RPS    float64        `json:"rps"`              // traffic the visitor is running
	Live   *engine.State  `json:"live,omitempty"`   // latest live-preview snapshot
	Report *engine.Report `json:"report,omitempty"` // latest load test, preferred over Live
}

type Change struct {
	Op     string  `json:"op"` // set_param | insert_between
	NodeID string  `json:"nodeId"`
	Field  string  `json:"field"`
	Value  float64 `json:"value"`
	Kind   string  `json:"kind"`
	Label  string  `json:"label"`
	From   string  `json:"from"`
	To     string  `json:"to"`
}

type Fix struct {
	Title   string   `json:"title"`
	Why     string   `json:"why"`
	Changes []Change `json:"changes"`
}

type Advice struct {
	Summary          string `json:"summary"`
	BottleneckNodeID string `json:"bottleneckNodeId"`
	Fixes            []Fix  `json:"fixes"`
}

// ErrRefused means the model declined; the caller should show a plain message.
var ErrRefused = errors.New("the AI declined to analyze this design")

// Rules explains the simulation model; the connector shares it with Claude and ChatGPT.
const Rules = `How the simulator works (reason with these rules, not general intuition):
- capacity is requests/second per replica; a node's total capacity = capacity x replicas. Utilization = arriving rps / total capacity.
- Above 100% utilization a node buffers requests (maxBacklog, default 1 second of capacity); once the buffer is full it drops requests, which become errors.
- Latency at a node = latencyMs plus time waiting for a free worker. Each replica has about capacity x latencyMs / 1000 workers (at least 1). Waiting is small until a node is nearly full, then climbs steeply: with one worker it equals latencyMs at 50% utilization, with 6 workers only at about 90%. More replicas shorten it further. Above 100% utilization the buffer adds its own wait.
- users (client), load balancers, API gateways (gateway), rate limiters (ratelimiter) and queues split traffic evenly across their outgoing edges. Every other kind sends every request to each outgoing edge (calls).
- A cache or CDN answers hitRate of requests itself and forwards the rest.
- A queue accepts bursts into a large buffer and drains at its capacity: it trades errors for delay.
- A pub/sub topic (pubsub) buffers like a queue but delivers every message to each outgoing edge (every subscriber).
- A node's service field names the cloud service it stands for (for example aws.sqs or gcp.cloud-run); its behavior comes from its kind.
- A rate limiter rejects traffic above its capacity immediately, which protects downstream components.
- degraded is the share of a node's capacity that is lost; 1 means the node is down. Load balancers, gateways, rate limiters, queues and users skip a down target when another target is up, so replicas behind a load balancer survive one failure; a lone down node fails everything sent to it.
- timeoutMs on a node makes callers give up when the path from that node is slower; those requests fail. retries on a node makes callers retry failed or timed-out calls that many times: it hides occasional failures but multiplies load on an overloaded node (a retry storm).
- A load test ramps up, spikes, holds steady (soak), follows one day (rising from startRps at its quietest to peakRps halfway and back) or replays recorded traffic (custom). Time is real: a day has 86400 seconds, and scale delays and cooldowns keep their length.
- A load test's outages list what goes wrong with a component from atS for forS seconds. It is down, unless lost gives the share of its capacity that goes or slower says how many times longer each request takes. A slowed component keeps the same workers, so its capacity falls by the same factor.
- A load test's slowest is the moment with the longest average response: how many ms of it each component spent working (workMs) and keeping requests waiting (waitMs), and networkMs on connections. The parts add up to its latencyMs, so the largest part is where a fix saves most.
- maxReplicas above replicas turns on autoscaling: after scaleDelayS (default 30s) above targetUtil (default 0.7) the node adds replicas up to maxReplicas, and removes them one at a time when well below target. Errors during the delay are expected.
- breakerThreshold on a node is a circuit breaker: once more than that share of calls to it fail, callers fail 90% of calls at once for breakerCooldownS (default 10s) and send the rest as probes. It stops retry storms and lets the node recover, at the cost of fast errors.
- warmupS on a cache or CDN means it starts empty and reaches its hitRate over that many seconds; a restart or outage empties it again, so the database takes the full load meanwhile.
- An edge's latencyMs is network time on that connection (for example between regions); it adds to every request that crosses it.
- readReplicas on a database adds read-only capacity (capacity x readReplicas). Request types with writes true can't use it; with no request types all traffic counts as reads.
- shards on a database splits its data. Replicas and read replicas are per shard, so capacity and cost both multiply by shards, and writes scale too. hotShare is the share of requests that go to the busiest shard, when that is more than an even split. utilization is then the busiest shard's and othersUtil the others': adding shards doesn't relieve a busiest shard whose hotShare stays the same, so give every shard more replicas, or put a cache in front. Spreading the hot data (a lower hotShare) needs a different way to split it, which only the person can decide.
- Request types with writes true are never answered by a cache or cdn: they always go through to what is behind it.
- maxConcurrent on a server is how many requests one replica holds at once, like a thread or connection pool; 0 means no limit. A request keeps its place until every dependency has answered, so a server passes at most maxConcurrent x replicas / (seconds per request, dependencies included) req/s, however low its own load. When it is full (atLimit in results), more requests wait and then fail. A slow dependency is then the real cause: shorten its timeoutMs, give it a circuit breaker, speed it up, or raise the limit or replicas.
- Without maxConcurrent a slow dependency only adds latency to its callers. Real servers often do have such a limit, so mention that risk where a dependency is slow.
- latencyMs is an average: individual requests vary, so p99 is about 4.6x latencyMs for a single idle node, and grows as waiting does. A few slow requests (cache misses, a slow request type) can set p99 while barely moving the average.
- Served traffic estimates the requests offered this tick that finish across their required paths. Requests still in buffers are neither served nor failed. Fan-out estimates assume independent dependency outcomes.
- Request types divide client traffic in proportion to their weights. A type with routes listed for a component uses only those outgoing edges at that component. At other components it follows the default routes. All types share capacity and buffers.
- A request type's queueableShare goes through queueRoutes where configured and uses its usual routes elsewhere. A queueable request responds when its first queue or pub/sub topic accepts it. A full broker rejects new arrivals. Workers and downstream failures still affect component metrics, but do not change acknowledgements already sent. In results, lostQueued is the share of queued work that failed after that, and leftInQueues is how many requests were still waiting at the end: users see neither, so point them out. A path without a broker waits for its regular response.
- search, storage (object storage) and external (a third-party API) are backends like a database; an external API is slow and usually can't be scaled by the visitor, so cache in front of it or queue calls to it instead.`

const system = `You are a senior infrastructure engineer reviewing a system design that a visitor drew in a load simulator.
You get the graph, the traffic they ran, and simulation results. Explain what broke and how to fix it, grounded in the numbers.

` + Rules + `

Write for a curious engineer, in plain sentences, no headings or markdown. The summary is 2-4 sentences: name the bottleneck, say at what traffic it saturates and why, and what the visitor would see.
Return 1-3 fixes, most effective first. Each fix's changes must be concrete and valid for this graph:
- set_param: nodeId of an existing node, field one of capacity, replicas, latencyMs, hitRate, maxBacklog, maxReplicas, retries, timeoutMs, breakerThreshold, readReplicas, shards (databases only), maxConcurrent (servers only), and the new value. Use replicas for horizontal scaling, or maxReplicas for autoscaling.
- insert_between: put a new node of kind (loadbalancer, gateway, ratelimiter, server, cache, cdn, queue, pubsub, database, search, storage) with a short label on the existing edge from -> to.
Size each fix with the rules above so the bottleneck stays under 85% utilization at the peak traffic tested, and check it does not just move the bottleneck to the next node; if it does, include that change too.
Fill unused fields with "" or 0. bottleneckNodeId is "" only if nothing is under strain.`

var schema = map[string]any{
	"type":                 "object",
	"additionalProperties": false,
	"required":             []string{"summary", "bottleneckNodeId", "fixes"},
	"properties": map[string]any{
		"summary":          map[string]any{"type": "string"},
		"bottleneckNodeId": map[string]any{"type": "string"},
		"fixes": map[string]any{
			"type": "array",
			"items": map[string]any{
				"type":                 "object",
				"additionalProperties": false,
				"required":             []string{"title", "why", "changes"},
				"properties": map[string]any{
					"title": map[string]any{"type": "string"},
					"why":   map[string]any{"type": "string"},
					"changes": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []string{"op", "nodeId", "field", "value", "kind", "label", "from", "to"},
							"properties": map[string]any{
								"op":     map[string]any{"type": "string", "enum": []string{"set_param", "insert_between"}},
								"nodeId": map[string]any{"type": "string"},
								"field":  map[string]any{"type": "string", "enum": []string{"capacity", "replicas", "latencyMs", "hitRate", "maxBacklog", "maxReplicas", "retries", "timeoutMs", "breakerThreshold", "readReplicas", "shards", "maxConcurrent", ""}},
								"value":  map[string]any{"type": "number"},
								"kind":   map[string]any{"type": "string", "enum": []string{"loadbalancer", "gateway", "ratelimiter", "server", "cache", "cdn", "queue", "pubsub", "database", "search", "storage", ""}},
								"label":  map[string]any{"type": "string"},
								"from":   map[string]any{"type": "string"},
								"to":     map[string]any{"type": "string"},
							},
						},
					},
				},
			},
		},
	},
}

const trimmedSamples = 30

// TrimReport keeps the prompt small: about 30 samples tell the story. They are the first, the
// last and the worst moment of each stretch between, so a short failure isn't lost.
func TrimReport(r *engine.Report) *engine.Report {
	if r == nil {
		return r
	}
	c := *r
	c.MeanIn, c.MeanReplicas = nil, nil // only for working out costs
	c.Profile.Points = nil              // the samples show the same traffic
	if n := len(r.Series); n > trimmedSamples {
		c.Series = make([]engine.Sample, trimmedSamples)
		c.Series[0], c.Series[trimmedSamples-1] = r.Series[0], r.Series[n-1]
		stretches := trimmedSamples - 2
		for i := range stretches {
			c.Series[i+1] = slices.MaxFunc(r.Series[1+i*(n-2)/stretches:1+(i+1)*(n-2)/stretches], func(a, b engine.Sample) int {
				return cmp.Or(cmp.Compare(a.ErrorRate, b.ErrorRate), cmp.Compare(a.P99Ms, b.P99Ms))
			})
		}
	}
	return &c
}

// Analyze calls Claude with the visitor's own apiKey.
func Analyze(ctx context.Context, apiKey string, in Input) (Advice, error) {
	in.Report = TrimReport(in.Report)
	payload, err := json.Marshal(in)
	if err != nil {
		return Advice{}, err
	}
	client := anthropic.NewClient(option.WithAPIKey(apiKey))
	resp, err := client.Beta.Messages.New(ctx, anthropic.BetaMessageNewParams{
		Model:     model,
		MaxTokens: 16000,
		System:    []anthropic.BetaTextBlockParam{{Text: system}},
		Messages: []anthropic.BetaMessageParam{
			anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock("Here is the design and what happened under load:\n" + string(payload))),
		},
		OutputConfig: anthropic.BetaOutputConfigParam{
			Effort: anthropic.BetaOutputConfigEffortMedium,
			Format: anthropic.BetaJSONOutputFormatParam{Schema: schema},
		},
		Fallbacks: anthropic.BetaFallbacksParamOfDefault(),
		Betas:     []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01},
	})
	if err != nil {
		return Advice{}, err
	}
	if resp.StopReason == anthropic.BetaStopReasonRefusal {
		return Advice{}, ErrRefused
	}
	for _, b := range resp.Content {
		if t, ok := b.AsAny().(anthropic.BetaTextBlock); ok {
			var a Advice
			if err := json.Unmarshal([]byte(t.Text), &a); err != nil {
				return Advice{}, fmt.Errorf("could not read the AI's answer: %w", err)
			}
			return a, nil
		}
	}
	return Advice{}, fmt.Errorf("the AI returned no answer (stop reason %s)", resp.StopReason)
}
