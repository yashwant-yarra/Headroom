# Headroom

Draw a system design, turn up the traffic, and watch where it breaks. Claude explains the bottleneck and proposes fixes you can apply in one click.

![Headroom: three app servers overloaded behind a load balancer](docs/screenshot.jpg)

## What you can do

- **Build a design.** Drag users, CDNs, API gateways, load balancers, rate limiters, app servers, caches, queues, databases, search indexes, object storage and external APIs onto the canvas and connect them.
- **Watch it under load.** Requests flow as particles. Each component fills like a gauge as it gets busier: amber under strain, red once it's overloaded and dropping requests.
- **Run a load test.** Ramp, spike or hold traffic for up to 10 minutes on the server. The report shows where the design tops out, which component maxes out first, and when requests start failing.
- **Ask Claude or ChatGPT on your own plan.** Add Headroom as a connector once, then press Ask Claude or Ask ChatGPT. The assistant load-tests your design, tries a fix, and sends back a link that opens the fixed design.
- **Or ask here with your own Anthropic API key.** Claude reads the design and the load-test report, names the bottleneck, and proposes concrete changes. Apply one and the test re-runs so you can see if it worked.
- **Share it.** A design fits in a link. Your work also autosaves in the browser.

## How it works

One simulation engine in Go (`engine/`) runs in two places:

- **In the browser**, compiled to WebAssembly, for the live preview at 10 ticks per second.
- **On the server**, natively, for load tests.

The live view and the load-test report always agree because they're the same code.

The model is deliberately simple, so it's easy to reason about:
- A component's capacity is req/s per replica times its replicas.
- Above 100% utilization it buffers requests, then drops them once the buffer is full.
- Latency grows as `base / (1 − utilization)`, plus the time spent waiting in the buffer.
- Load balancers, API gateways, rate limiters and queues split traffic across their outputs; servers call every dependency.
- A rate limiter has no buffer: it rejects everything above its limit at once.
- Caches and CDNs answer their hit rate and forward the misses. Queues trade errors for delay.

The AI endpoint (`internal/ai`) sends Claude the graph and results and asks for a structured answer of the changes to make.

The site has no AI key of its own. Visitors paste their own Anthropic key, which is used for that request only and never stored or logged, so they pay for their own usage.

### Connector for Claude and ChatGPT

`/mcp` is an [MCP](https://modelcontextprotocol.io) server (`internal/connector`), so people can use Headroom from Claude or ChatGPT and their own subscription pays for the AI. It has two tools:

- `run_load_test(link, profile?)` runs the engine on a share link and returns the report.
- `apply_fixes(link, changes, profile?)` applies changes, re-runs the test, and returns the report before and after, plus a link that opens the fixed design.

The design travels inside the share link, so the server stores nothing. It runs stateless, so any instance can answer.

To add it, use your deployed address plus `/mcp`:
- **Claude:** Settings, then Connectors, then add a custom connector.
- **ChatGPT:** turn on developer mode under Settings, Apps, Advanced, then create an app.

Both need a paid plan.

```
engine/          simulation (pure Go, tested)
cmd/wasm/        browser build of the engine
cmd/server/      HTTP API + static files
internal/ai/     Claude prompt, schema, call
internal/connector/  MCP server for Claude and ChatGPT
web/             React + Vite + React Flow frontend
```

## Run locally

Requires Go 1.26+ and Node 22+.

```bash
make dev               # API on :8080, app on http://localhost:5173
```

Run the tests:

```bash
make test
```

Run a production-like build on one port:

```bash
make run               # http://localhost:8080
```

## Deploy to Google Cloud Run

Enable the APIs once in your GCP project:

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
```

Deploy, building from the `Dockerfile`:

```bash
gcloud run deploy headroom --source . --region us-central1 \
  --allow-unauthenticated --max-instances 3
```

No secrets are needed: AI usage is paid by each visitor, through their own key or their own Claude or ChatGPT plan. Set a budget alert in GCP Billing for the hosting itself.

## License

MIT
