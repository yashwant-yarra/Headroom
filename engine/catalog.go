package engine

// Catalog holds the default node for each kind. The browser reads it via WASM
// so defaults live in one place.
var Catalog = map[Kind]Node{
	Client:       {Kind: Client, Label: "Users", RPS: 200},
	LoadBalancer: {Kind: LoadBalancer, Label: "Load Balancer", Capacity: 20000, Replicas: 1, LatencyMs: 1},
	Server:       {Kind: Server, Label: "App Server", Capacity: 300, Replicas: 1, LatencyMs: 20},
	Cache:        {Kind: Cache, Label: "Cache", Capacity: 10000, Replicas: 1, LatencyMs: 2, HitRate: 0.8},
	Database:     {Kind: Database, Label: "Database", Capacity: 500, Replicas: 1, LatencyMs: 15},
	Queue:        {Kind: Queue, Label: "Queue", Capacity: 200, Replicas: 1, LatencyMs: 5, MaxBacklog: 50000},
}

// splits reports whether a kind divides its output evenly across outgoing
// edges (routing) rather than sending every request to each of them (calls).
func splits(k Kind) bool { return k == Client || k == LoadBalancer || k == Queue }
