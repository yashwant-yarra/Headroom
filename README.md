# Headroom

Draw a system design, turn up the traffic, and watch where it breaks. Claude explains the bottleneck and proposes fixes you can apply in one click.

![Headroom: three app servers overloaded behind a load balancer](docs/screenshot.jpg)

## What you can do

- **Build a design.** Drag users, load balancers, app servers, caches, databases and queues onto the canvas and connect them.
- **Watch it under load.** Requests flow as particles. Each component fills like a gauge as it gets busier: amber under strain, red once it's overloaded and dropping requests.
- **Run a load test.** Ramp, spike or hold traffic for up to 10 minutes on the server. The report shows where the design tops out, which component maxes out first, and when requests start failing.
- **Ask Claude or ChatGPT on your own plan.** Add Headroom as a connector once, then press Ask Claude or Ask ChatGPT. The assistant load-tests your design, tries a fix, and sends back a link that opens the fixed design.
- **Or ask here.** Claude reads the design and the load-test report, names the bottleneck, and proposes concrete changes. Apply one and the test re-runs so you can see if it worked.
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
- Load balancers and queues split traffic across their outputs; servers call every dependency.
- Caches answer their hit rate and forward the misses. Queues trade errors for delay.

The AI endpoint (`internal/ai`) sends Claude the graph and results and asks for a structured answer of the changes to make.

Requests use the site owner's key, rate-limited per visitor. Visitors can also paste their own Anthropic key, which is used for that request only and never stored or logged.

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
cp .env.example .env   # optional: add ANTHROPIC_API_KEY for the shared AI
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

Run these one-time setup commands in your GCP project:

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
printf '%s' "$ANTHROPIC_API_KEY" | gcloud secrets create anthropic-api-key --data-file=-
PROJECT_NUMBER=$(gcloud projects describe "$(gcloud config get-value project)" --format='value(projectNumber)')
gcloud secrets add-iam-policy-binding anthropic-api-key \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor
```

Deploy, building from the `Dockerfile`:

```bash
gcloud run deploy headroom --source . --region us-central1 \
  --allow-unauthenticated --max-instances 3 \
  --set-secrets ANTHROPIC_API_KEY=anthropic-api-key:latest
```

**Cost controls.** Set a monthly spend limit in the Anthropic Console and a budget alert in GCP Billing.

The per-visitor rate limits are held in memory per instance, so `--max-instances` also caps how many AI calls can run at once. Without `ANTHROPIC_API_KEY` set, the AI works only for visitors who bring their own key.

## License

MIT
