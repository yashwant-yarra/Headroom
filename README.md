# Headroom

Draw a system design, turn up the traffic, and watch where it breaks. Claude explains the bottleneck and proposes fixes you can apply in one click.

![Headroom: three app servers overloaded behind a load balancer](docs/screenshot.jpg)

The home page opens two workspaces:

![Headroom home page: four trucks under a bridge, showing how much headroom each component has at 750 requests a second](docs/homepage.jpg)

- **System Design** is the simulator. The home page examples open a fresh canvas and leave your autosaved workspace intact.
- **Application Design** maps the screens and steps of an app on a separate canvas. See [Application Design](#application-design).

Both work on a phone: the canvas fills the screen, and components and settings open in a sheet under it.

## What you can do in System Design

- **Build a design.** Drag users, CDNs, API gateways, load balancers, rate limiters, app servers, caches, queues, pub/sub topics, databases, search indexes, object storage and external APIs onto the canvas and connect them. Or pick AWS, Google Cloud and Azure services, which come with typical capacities and latencies. Search the palette to find one, and draw group boxes around regions or networks.
- **Watch it under load.** Connections are roads with traffic moving along them, and a gauge on the edge of each component fills as it gets busier: amber under strain, red once it's overloaded and dropping requests. The sign beside the traffic control shows how much headroom the busiest component has left. Press it to open that component.
- **Mix request types.** In the Traffic tab, name the requests, set their relative weights and choose the connections each type uses at a branch. The Mixed reads and writes example sends 80% of traffic through a cache and 20% straight to the same database.
- **Queue part of a request type.** Set its queueable share and choose any route overrides in the Traffic tab. The Checkout with queueable orders example sends 75% of orders through a queue and 25% to the workers directly.
- **Break things on purpose.** Mark a component Degraded or Down and watch load balancers route around it, or set caller timeouts and retries and watch a retry storm build. Turn on autoscaling to see replicas arrive after a delay, add a circuit breaker to stop a retry storm, or let a cold cache warm up and watch the database take the hit. Limit how many requests a server holds at once, then slow its database down and watch the server fill up. Chaos mode takes random components down in the live preview.
- **Model the network and the data tier.** Put latency on a connection, or on every connection leaving a group box to make it a region. Give a database read replicas, split it into shards with one busier than the rest, and mark which request types write.
- **Run a load test.** Ramp, spike or hold traffic, follow a whole day from its quietest hour to its busiest, or replay traffic you recorded, pasted or from a CSV file. Tests last up to 24 hours of simulated time and take a second or so. Add failures to see how the design copes: a component can go down, slow down or lose part of its capacity, and several can follow or overlap. The report shows where the design tops out, which component maxes out first, when requests start failing, p99 latency, and how far autoscaling went. It also shows work that failed after a queue had accepted it, and what was still waiting in queues at the end, which users of the system wouldn't see.
- **See where the time goes.** The live preview and each report split the average response time by component, into working and waiting in line, with time on the network as its own part.
- **Set targets and compare.** Give the design targets for p99, failures and monthly cost, and each load test shows pass or fail. Pin a result as a baseline, change the design, and run again to see the difference on the same chart.
- **Find the cheapest design.** Headroom tries different numbers of replicas, read replicas and shards, a cache in front of each database, autoscaling and queue sizes, and keeps the cheapest that meets your targets in your load test, with room for extra traffic. If nothing does, it says what is in the way.
- **Take a challenge.** Pick one of ten from the **Examples** menu, such as scaling the monolith to 2,000 req/s under $1,500 a month, riding out a slow database or clearing a rush of orders, and pass its load test. Users have to reach a database, whatever is going to fail has to stay in use, and components keep their standard capacity, latency and hit rate.
- **Make a challenge.** Under **Make this a challenge** in the Load test tab, share a design with its load test and targets by link. Headroom first checks that the design misses its targets, and says whether its own search found an answer, or that the design is too large to search. The link holds the whole challenge, so nothing is stored on a server.
- **Read the cost.** An estimated monthly cost sits next to latency (average and p99) and failure rate.
- **Ask Claude or ChatGPT on your own plan.** Add Headroom as a connector once, then press Ask Claude or Ask ChatGPT. The assistant load-tests your design, tries a fix, and sends back a link that opens the fixed design.
- **Or ask here with your own Anthropic API key.** Claude reads the design and the load-test report, names the bottleneck, and proposes concrete changes. Apply one and the test re-runs so you can see if it worked.
- **Share it.** A design fits in a link. The **File** menu (the page symbol) exports it as a report to read or print, with a picture, the latest load test, targets, settings and costs, as an image, or as a JSON file to import later. Your work also autosaves in the browser. Opening someone's link leaves that work alone: edits to a shared design are kept in the link itself, and **Open my draft** returns to yours. Undo with Ctrl+Z, redo with Ctrl+Shift+Z or Ctrl+Y, and duplicate the selected component with Ctrl+D. On a Mac, use Cmd instead of Ctrl.

## Application Design

Map screens, authentication, logic, data and outcomes, and the ways users move between them.

- **Build a flow.** Search the component palette, then click or drag a component to add it. Label transitions with user actions or branch results, and set the starting step. **Tidy** (the tree symbol) arranges the steps by their distance from the start.
- **Walk through it.** Start a walkthrough and follow the flow one step at a time. The checkout example includes a payment failure and retry.
- **Check it.** Flow checks point out steps that can't be reached, dead ends, and decisions with fewer than two branches.
- **Take it with you.** Download the flow as a Markdown spec or as an image.

## How it works

One simulation engine in Go (`engine/`) runs in two places:

- **In the browser**, compiled to WebAssembly, for the live preview at 10 ticks per second.
- **On the server**, natively, for load tests.

The live preview and load tests use the same model. The preview follows your traffic controls, while a load test starts fresh and follows the chosen profile. Tests over 10 minutes take longer steps while little changes and 0.1 s steps around failures and scaling. Their chart shows the worst moment of each stretch, so a short failure in a long day stays visible.

The model is deliberately simple, so it's easy to reason about:
- A component's capacity is req/s per replica times its replicas.
- Above 100% utilization it buffers requests, then drops them once the buffer is full.
- Latency is the base latency plus time spent waiting for a free worker. A replica has `capacity × base latency` workers, so more replicas or workers mean less waiting at the same utilization. Waiting builds up and drains over time, as real lines do. Tests check this against a simulation that follows every request (`engine/accuracy_test.go`).
- Clients, load balancers, API gateways, rate limiters and queues split traffic across their outputs. Servers call every dependency, and pub/sub topics deliver every message to each subscriber.
- A rate limiter has no buffer: it rejects everything above its limit at once.
- A down component has no capacity. Splitting components skip down targets while another is up.
- A slowed component keeps the same workers. Each request occupies one for longer, so it also serves fewer.
- Callers give up after a component's timeout, and retry failed calls as many times as its retries allow, which adds load while it struggles.
- Autoscaling adds replicas, up to a maximum, once utilization has stayed above the target for the scale delay. It removes them one at a time when utilization stays below half the target.
- A circuit breaker opens once more than its threshold of calls fail. Callers then fail 90% of calls at once and send the rest as probes until the cooldown ends.
- A cache with a warm-up time starts empty and reaches its hit rate over that time. An outage empties it again.
- Connection latency adds to every request that crosses it.
- Read replicas add read-only capacity to a database. Request types marked as writes use only the primary.
- A database can be split into shards, each with its own replicas and read replicas. Requests spread evenly unless you say what share the busiest shard gets. That shard then fills up first, and its utilization is the one shown.
- Service times vary: base latency is an average, and 1 request in 100 takes over 4.6 times as long even when nothing is busy. p95 and p99 include this.
- A server can have a limit on requests at once, like a thread pool. Each request counts until every component it calls has answered, so a slow database can fill up the servers that call it. Timeouts and circuit breakers free them sooner. There is no limit unless you set one.
- AWS, Google Cloud and Azure services cost their list price per replica and per million requests, from December 2026 (`web/src/prices.ts`). Everything else costs what is typical for its kind. You can set your own price on any component. Storage and data transfer aren't included.
- Capacities, latencies and prices are typical figures. For answers about a real system, open **Match a real load test** in the Load test tab and paste what you measured: traffic, latency and failures. Headroom finds the capacity and base latency that explain it, says how sure it can be, and shows what it expects next to what you measured (`engine/fit.go`).
- The cheapest design is found by running your load test on dozens of designs (`engine/cheapest.go`). The search never changes what one replica can do, nor base latencies, timeouts or outside services. Work that fails after a queue accepted it counts as failed, and queues have to catch up by the end of the test unless your design already meets the targets without that.
- Caches and CDNs answer their hit rate and forward the misses. Request types marked as writes always pass through to what is behind them. Queues trade errors for delay.
- Synchronous throughput estimates how many requests offered in a tick complete along their required paths. Fan-out estimates assume independent dependency outcomes.
- Queueable traffic responds when its first queue or pub/sub topic accepts it. A full queue rejects new arrivals while previously accepted work continues to drain. A path without a queue or topic uses the standard response timing.
- The live preview and load tests use the saved request mix. Request types share each component's capacity and backlog. Load-test reports show peak traffic, response latency, failure rate, and ending throughput for synchronous and queueable traffic.

The AI endpoint (`internal/ai`) sends Claude the graph and results and asks for a structured answer of the changes to make.

Visitors pay for their own Anthropic usage. The browser remembers their key for the current tab. The server forwards it to Anthropic for each request and keeps it out of server storage and logs.

### Connector for Claude and ChatGPT

`/mcp` is an [MCP](https://modelcontextprotocol.io) server (`internal/connector`), so people can use Headroom from Claude or ChatGPT and their own subscription pays for the AI. It has two tools. Both run a one-minute ramp to three times the design's traffic, unless `profile` sets another traffic shape, peak, length or failures:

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
firestore.rules  owner-only access to saved designs
```

## Run locally

Requires Go 1.26+ and Node 24.12+. GitHub and the `Dockerfile` use Node 26.

```bash
make dev               # API on :8080, app on http://localhost:5173
```

You can also run `npm run dev` from `web/` after installing dependencies. Both commands wait for the Go API before opening the Vite server. Set `PORT` before starting if you need a different API port.

Run the Go and frontend tests and the type check:

```bash
make test
```

GitHub runs the same command, and a production build, on every push and pull request.

Run a production-like build on one port:

```bash
make run               # http://localhost:8080
```

The server reads these environment variables, all optional:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Port for the API and the built app |
| `STATIC_DIR` | `web/dist` | Folder of the built app |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID` | none | [Sign-in and saved designs](#enable-sign-in-and-saved-designs), which stay off unless all four are set |

Only `make dev` and `npm run dev` read the `.env` file, and only for the Firebase values.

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

To deploy each change on its own, connect the repository under the service's **Source** tab and set the branch to `^production$`. GitHub moves that branch to each commit on `main` that passes the tests.

### Enable sign-in and saved designs

1. Register a web app in a Firebase project for Headroom. Enable Google in Firebase Authentication, add your Headroom hostname to Authorized domains, and create the default Cloud Firestore database. Add `localhost` to Authorized domains if you plan to sign in during local development.
2. Deploy the owner-only library rules and indexes with `firebase deploy --only firestore --project YOUR_FIREBASE_PROJECT`. Use a dedicated Firebase project, or merge these rules and index settings with those already deployed to a shared project.
3. Set `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, and `FIREBASE_APP_ID` on the Go server using the Firebase web app values. For local development put the values in a root `.env` file copied from `.env.example`, then run `make dev`. Already exported values take precedence. For Cloud Run set the values on the service and deploy the revision. These four values are published as client configuration. The browser uses the signed-in account and Firestore rules to access its saved copies.

Open **My designs**, sign in with Google, and use **Save a copy** to store the current canvas under a name. Both workspaces autosave their drafts separately. My designs opens a saved copy in its original workspace. Use **Save a copy** to keep another version or the dustbin to remove one.

## License

MIT
