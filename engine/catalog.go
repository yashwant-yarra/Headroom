package engine

// Catalog holds the default node for each kind. The browser has a copy, web/src/catalog.json,
// so that a design can be drawn before the engine has loaded. TestCatalogCopy keeps the two the same.
var Catalog = map[Kind]Node{
	Client:       {Kind: Client, Label: "Users", RPS: 200},
	LoadBalancer: {Kind: LoadBalancer, Label: "Load Balancer", Capacity: 20000, Replicas: 1, LatencyMs: 1},
	Server:       {Kind: Server, Label: "App Server", Capacity: 300, Replicas: 1, LatencyMs: 20},
	Cache:        {Kind: Cache, Label: "Cache", Capacity: 10000, Replicas: 1, LatencyMs: 2, HitRate: 0.8},
	Database:     {Kind: Database, Label: "Database", Capacity: 500, Replicas: 1, LatencyMs: 15},
	Queue:        {Kind: Queue, Label: "Queue", Capacity: 200, Replicas: 1, LatencyMs: 5, MaxBacklog: 50000},
	CDN:          {Kind: CDN, Label: "CDN", Capacity: 50000, Replicas: 1, LatencyMs: 10, HitRate: 0.9},
	Gateway:      {Kind: Gateway, Label: "API Gateway", Capacity: 5000, Replicas: 1, LatencyMs: 5},
	RateLimiter:  {Kind: RateLimiter, Label: "Rate Limiter", Capacity: 1000, Replicas: 1, LatencyMs: 1},
	Search:       {Kind: Search, Label: "Search Index", Capacity: 800, Replicas: 1, LatencyMs: 30},
	Storage:      {Kind: Storage, Label: "Object Storage", Capacity: 3500, Replicas: 1, LatencyMs: 40},
	External:     {Kind: External, Label: "External API", Capacity: 100, Replicas: 1, LatencyMs: 250},
	PubSub:       {Kind: PubSub, Label: "Pub/Sub Topic", Capacity: 5000, Replicas: 1, LatencyMs: 20, MaxBacklog: 1000000}, // buffers, then delivers to every subscriber
}

// splits reports whether a kind divides its output evenly across outgoing
// edges (routing) rather than sending every request to each of them (calls).
func splits(k Kind) bool {
	return k == Client || k == LoadBalancer || k == Queue || k == Gateway || k == RateLimiter
}

// caches reports whether a kind answers HitRate of requests itself.
func caches(k Kind) bool { return k == Cache || k == CDN }
