package engine

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"slices"
)

// Price is what a component costs in USD.
type Price struct {
	Month   float64 `json:"month"`   // for each replica
	Million float64 `json:"million"` // for a million requests
}

// Option is one way to build a design. Cheapest works out how large each component has to be.
type Option struct {
	Graph  Graph            `json:"graph"`
	Prices map[string]Price `json:"prices"`
}

// Goals are what a design has to achieve at the worst moment of a load test.
type Goals struct {
	P99Ms     *float64 `json:"p99Ms,omitempty"`     // no limit unless set
	ErrorRate *float64 `json:"errorRate,omitempty"` // 1% unless set
	Spare     float64  `json:"spare,omitempty"`     // extra traffic it has to take as well, as a share
}

// Plan is the cheapest design found that achieves the goals.
type Plan struct {
	Met      bool      `json:"met"`
	Option   int       `json:"option"`
	Settings []Setting `json:"settings"`       // what to change in that option
	Now      Report    `json:"now"`            // the first option as it is, without its samples
	Then     Report    `json:"then"`           // the design found; if none was, the first option with more than enough of everything
	Full     string    `json:"full,omitempty"` // if none was: a component that still fills up
	Tried    int       `json:"tried"`          // load tests it ran
	Rushed   bool      `json:"rushed,omitempty"`
}

const (
	maxOptions     = 6
	plenty         = 1000       // replicas: the most a component can have
	searchWork     = 24_000_000 // steps x size of the design that a search simulates: this bounds what it can cost
	fewestTries    = 14         // a search that can't try this many designs isn't worth starting
	secondsInMonth = 730 * 3600
)

// Cheapest sizes each option so that it achieves the goals under a load test, and returns the one
// that costs least. It sets replicas, read replicas, shards, autoscaling, rate limits, and the
// drain rate and buffer of queues. It leaves alone what adding money doesn't change: the
// capacity of one replica, base latencies, timeouts, and services someone else runs.
//
// Two rules keep it from saving money by losing work out of sight of users: work behind a queue
// counts as failed if it is dropped, and queues have to catch up by the end of the test, unless
// the design already achieves the goals without that.
func Cheapest(options []Option, p Profile, goals Goals) (Plan, error) {
	if len(options) == 0 || len(options) > maxOptions {
		return Plan{}, fmt.Errorf("send 1..%d designs", maxOptions)
	}
	if err := p.Validate(); err != nil {
		return Plan{}, err
	}
	c := &search{p: p, p99: math.Inf(1), failures: breakingError, waiting: map[string]float64{}, known: map[string]trial{}}
	if goals.P99Ms != nil {
		c.p99 = *goals.P99Ms
	}
	if goals.ErrorRate != nil {
		c.failures = *goals.ErrorRate
	}
	if !(c.p99 >= 0 && c.failures >= 0 && c.failures <= 1 && goals.Spare >= 0 && goals.Spare <= 10) {
		return Plan{}, errors.New("targets need a p99 of 0 ms or more, failures of 0..1 and spare capacity of 0..10")
	}
	for _, o := range options {
		if err := o.Graph.Validate(); err != nil {
			return Plan{}, err
		}
		for _, price := range o.Prices {
			if !(price.Month >= 0 && price.Month <= 1e6 && price.Million >= 0 && price.Million <= 1e6) {
				return Plan{}, errors.New("prices must be 0..1e6 USD")
			}
		}
	}
	now, err := Run(options[0].Graph, p)
	if err != nil {
		return Plan{}, err
	}
	c.p = p.scaled(1 + goals.Spare)

	arrivals := make([][]need, len(options)) // with nothing in the way
	open := make([]Graph, len(options))
	for i, o := range options {
		open[i] = Graph{Nodes: slices.Clone(o.Graph.Nodes), Edges: o.Graph.Edges, RequestTypes: o.Graph.RequestTypes}
		for k := range open[i].Nodes {
			if n := &open[i].Nodes[k]; n.Kind == Queue {
				n.Capacity = 1e7
			}
		}
		var lost float64
		open[i], arrivals[i], lost = c.ample(open[i])
		c.lost = append(c.lost, lost)
		if c.work*fewestTries > searchWork*float64(i+1) {
			return Plan{}, errors.New("this design and test are too large to search. Use a shorter test")
		}
	}

	// A design that achieves the goals already can leave as much waiting in its queues as it does.
	first := c.try(0, options[0], options[0].Graph)
	for id, left := range first.left {
		if first.achieved {
			c.waiting[id] = left
		}
	}
	var starts []candidate
	if first = c.try(0, options[0], options[0].Graph); first.ok {
		starts = append(starts, candidate{0, options[0].Graph, first.cost})
	}
	for i, o := range options {
		starts = append(starts, c.sizes(i, o, arrivals[i])...)
	}
	slices.SortStableFunc(starts, func(a, b candidate) int {
		return cmp.Compare(a.cost, b.cost)
	})
	out := Plan{Now: now}
	if len(starts) == 0 {
		if out.Then, err = Run(open[0], p); err != nil {
			return Plan{}, err
		}
		out.Full = out.Then.FirstSaturated
	} else {
		best := starts[0]
		for _, start := range starts[:min(3, len(starts))] {
			if better := c.trim(options[start.option], start); better.cost < best.cost {
				best = better
			}
		}
		best = c.tidy(options[best.option], best)
		if out.Then, err = Run(best.g, p); err != nil {
			return Plan{}, err
		}
		out.Met, out.Option, out.Settings = true, best.option, differences(options[best.option].Graph, best.g)
	}
	out.Now.Series, out.Then.Series = nil, nil
	out.Tried, out.Rushed = c.tried, c.spent()
	return out, nil
}

func (p Profile) scaled(by float64) Profile {
	p.StartRPS, p.PeakRPS = min(1e6, p.StartRPS*by), min(1e6, p.PeakRPS*by)
	p.Points = slices.Clone(p.Points)
	for i := range p.Points {
		p.Points[i][1] = min(1e6, p.Points[i][1]*by)
	}
	return p
}

type search struct {
	p             Profile
	p99, failures float64
	waiting       map[string]float64 // requests each queue can still hold at the end
	work          float64
	tried         int
	known         map[string]trial
	lost          []float64 // by option: share of the work behind queues that fails whatever the size, as while a component is down
}

type candidate struct {
	option int
	g      Graph
	cost   float64
}

type trial struct {
	ok       bool // achieves the goals and follows the rules
	achieved bool // achieves the goals
	cost     float64
	left     map[string]float64 // requests in each queue at the end
}

func (c *search) spent() bool { return c.work > searchWork }

func weight(g Graph) float64 {
	return float64((len(g.Nodes) + len(g.Edges)) * (5 + len(g.RequestTypes)))
}

// try runs the load test on a design.
func (c *search) try(option int, o Option, g Graph) trial {
	key := fmt.Sprint(option, len(c.waiting))
	for _, n := range g.Nodes {
		key += fmt.Sprint(" ", n.Replicas, n.MaxReplicas, n.ReadReplicas, n.Shards, n.Capacity, n.MaxBacklog)
	}
	if t, ok := c.known[key]; ok {
		return t
	}
	if c.spent() {
		return trial{cost: math.Inf(1)}
	}
	c.tried++
	t := trial{ok: true, achieved: true, left: map[string]float64{}}
	size, behind := weight(g), behindQueues(g)
	allowed := max(c.failures, c.lost[option])
	var last State
	report, _ := run(g, c.p, func(_ *Sim, st State) bool {
		c.work += size
		if st.ErrorRate > c.failures || st.P99Ms > c.p99 {
			t.ok, t.achieved = false, false
			return false
		}
		for _, id := range behind {
			if n := st.Nodes[id]; n.Dropped > allowed*n.In+1e-6 {
				t.ok = false
			}
		}
		last = st
		return true
	})
	if t.achieved {
		for _, n := range g.Nodes {
			if isBroker(n.Kind) {
				t.left[n.ID] = last.Nodes[n.ID].Backlog
				if t.left[n.ID] > max(1.01*c.waiting[n.ID], n.Capacity*float64(baseReplicas(n))) {
					t.ok = false
				}
			}
		}
		t.cost = o.cost(g, report)
	}
	c.known[key] = t
	return t
}

// cost is what a design costs each month at the traffic of a load test. As in the browser, a whole
// day shows what a month is like, and a short test only the most that is needed.
func (o Option) cost(g Graph, r Report) (usd float64) {
	scaled := r.PeakReplicas
	if r.Profile.Type == "day" || r.Profile.Type == "custom" {
		scaled = r.MeanReplicas
	}
	for _, n := range g.Nodes {
		replicas, ok := scaled[n.ID]
		if !ok {
			replicas = float64(baseReplicas(n))
		}
		price := o.Prices[n.ID]
		usd += price.Month*(replicas+float64(n.ReadReplicas))*shardsOf(n) + price.Million/1e6*r.MeanIn[n.ID]*secondsInMonth
	}
	return usd
}

func shardsOf(n Node) float64 {
	if n.Kind != Database {
		return 1
	}
	return float64(max(1, n.Shards))
}

// behindQueues lists the components that work gets to through a queue or topic, where users
// don't see it fail.
func behindQueues(g Graph) (ids []string) {
	order, _ := topoOrder(g)
	behind := map[string]bool{}
	for _, i := range order {
		from := g.Nodes[i]
		if behind[from.ID] {
			ids = append(ids, from.ID)
		}
		for _, e := range g.Edges {
			if e.From == from.ID && (behind[from.ID] || isBroker(from.Kind)) {
				behind[e.To] = true
			}
		}
	}
	return ids
}

// sizeable reports whether more replicas of a component can be bought. The capacity of an outside
// service is up to whoever runs it.
func sizeable(n Node) bool { return n.Kind != Client && n.Kind != External }

// need is how much work reaches a component, in replicas kept fully busy.
type need struct {
	peak, low, writes float64 // the most, the least, and the most of it that only primaries can do
	in, meanIn        float64 // most and average requests per second
	backlog           float64 // most requests waiting
}

// ample is a design with more than enough of everything. It says what reaches each component
// then, and the share of the work behind queues that is lost even so.
func (c *search) ample(g Graph) (Graph, []need, float64) {
	g.Nodes = slices.Clone(g.Nodes)
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if !sizeable(*n) {
			continue
		}
		n.MaxReplicas = 0
		switch n.Kind {
		case Queue:
			n.MaxBacklog = 1e7
		case RateLimiter:
			n.Capacity = 1e7
		case PubSub:
			n.Replicas, n.MaxBacklog = plenty, 1e7
		case Database:
			n.Replicas, n.ReadReplicas, n.Shards, n.HotShare = plenty, 0, 0, 0
		default:
			n.Replicas = plenty
		}
	}
	needs := make([]need, len(g.Nodes))
	for i := range needs {
		needs[i].low = math.Inf(1)
	}
	c.tried++
	size, behind, lost := weight(g), behindQueues(g), 0.0
	report, _ := run(g, c.p, func(s *Sim, st State) bool {
		c.work += size
		for _, id := range behind {
			if n := st.Nodes[id]; n.In > 0 {
				lost = max(lost, n.Dropped/n.In)
			}
		}
		for i, n := range g.Nodes {
			ns, need := st.Nodes[n.ID], &needs[i]
			load := ns.Util * float64(baseReplicas(n))
			var writes, in float64
			for j, lane := range s.lanes {
				in += s.flows[i][j].in
				if lane.write {
					writes += s.flows[i][j].in
				}
			}
			need.peak, need.low = max(need.peak, load), min(need.low, load)
			need.in, need.backlog = max(need.in, ns.In), max(need.backlog, ns.Backlog)
			if in > 0 {
				need.writes = max(need.writes, load*writes/in)
			}
		}
		return true
	})
	for i, n := range g.Nodes {
		needs[i].meanIn = report.MeanIn[n.ID]
	}
	return g, needs, lost
}

// sizes finds a good size for an option in each of the ways that it can handle its queues and
// autoscaling. Every component is kept about as busy as the others; trim takes it from there.
func (c *search) sizes(option int, o Option, arrivals []need) (found []candidate) {
	var queues, servers bool
	for _, n := range o.Graph.Nodes {
		queues = queues || n.Kind == Queue
		servers = servers || n.Kind == Server && n.MaxReplicas <= baseReplicas(n)
	}
	scaling := []bool{false}
	if servers && (c.p.Type == "day" || c.p.Type == "custom") { // only these show what autoscaling saves
		scaling = append(scaling, true)
	}
	drains := []float64{1, 0.5, 0.15, 0.02} // from keeping up with the busiest moment to barely more than the average
	if !queues {
		drains = drains[:1]
	}
	for _, drain := range drains {
		g := o.Graph
		g.Nodes = slices.Clone(g.Nodes)
		for i := range g.Nodes {
			n, in := &g.Nodes[i], arrivals[i]
			each := float64(baseReplicas(*n))
			if want := roundedUp((in.meanIn + drain*(in.in-in.meanIn)) * 1.02 / each); n.Kind == Queue && want > 0 {
				n.Capacity = min(1e7, want)
			}
			if n.Kind == RateLimiter && in.in*1.02 > n.Capacity*each {
				n.Capacity = min(1e7, roundedUp(in.in*1.02/each))
			}
		}
		_, needs, _ := c.ample(g)
		for i := range g.Nodes {
			n := &g.Nodes[i]
			has := n.MaxBacklog
			if has <= 0 {
				has = n.Capacity * float64(baseReplicas(*n))
			}
			if want := needs[i].backlog * 1.1; isBroker(n.Kind) && want > has {
				n.MaxBacklog = min(1e7, roundedUp(want))
			}
		}
		for _, scale := range scaling {
			if best, ok := c.fill(option, o, g, needs, scale); ok {
				found = append(found, best)
			}
		}
	}
	return found
}

// fill finds how busy components can be kept.
func (c *search) fill(option int, o Option, g Graph, needs []need, scale bool) (best candidate, ok bool) {
	low, high := math.Log(0.05), math.Log(4) // buffers can carry a component through a short peak above 100%
	for k := range 8 {
		busy := (low + high) / 2
		if k == 0 {
			busy = math.Log(0.7)
		}
		sized := sized(g, needs, math.Exp(busy), scale)
		if t := c.try(option, o, sized); t.ok {
			best, ok, low = candidate{option, sized, t.cost}, true, busy
		} else {
			high = busy
		}
	}
	return best, ok
}

// sized gives each component enough replicas to be this busy at its peak.
func sized(g Graph, needs []need, busy float64, scale bool) Graph {
	g.Nodes = slices.Clone(g.Nodes)
	replicas := func(load float64) int { return int(min(plenty, max(1, math.Ceil(load/busy-1e-6)))) }
	for i := range g.Nodes {
		n, need := &g.Nodes[i], needs[i]
		if !sizeable(*n) || n.Kind == Queue || n.Kind == RateLimiter {
			continue
		}
		most := replicas(need.peak)
		scales := n.MaxReplicas > baseReplicas(*n)
		switch {
		case n.Kind == Database:
			*n = sizedDatabase(*n, need, busy)
		case scale && (n.Kind == Server || scales):
			n.Replicas, n.MaxReplicas = replicas(need.low), min(plenty, most+1)
		case scales:
			n.Replicas, n.MaxReplicas = most, max(n.MaxReplicas, most)
		default:
			n.Replicas = most
		}
	}
	return g
}

// sizedDatabase grows a database the way real ones grow: read replicas take reads, and shards
// take writes. It adds primaries to a shard only if nothing else does, as when one shard is
// much busier than the rest.
func sizedDatabase(n Node, need need, busy float64) Node {
	n.MaxReplicas = 0
	primaries := baseReplicas(n)
	best, bestExtra, bestCost := n, math.MaxInt, math.MaxInt
	for shards := 1; shards <= plenty; shards++ {
		share := max(n.HotShare, 1/float64(shards))
		all := int(math.Ceil(max(1, share*need.peak/busy-1e-6)))
		writers := int(math.Ceil(max(1, share*need.writes/busy-1e-6)))
		writers = max(writers, min(primaries, all))
		readers := max(0, all-writers)
		if readers <= 100 && writers <= plenty {
			extra, cost := max(0, writers-primaries), (writers+readers)*shards
			if extra < bestExtra || extra == bestExtra && cost < bestCost {
				best.Replicas, best.ReadReplicas, best.Shards = writers, readers, shards
				bestExtra, bestCost = extra, cost
			}
		}
		if all == 1 || share == n.HotShare && share > 1/float64(shards) && bestCost < math.MaxInt {
			break // more shards wouldn't help
		}
	}
	if n.Shards == 0 && best.Shards == 1 {
		best.Shards = 0
	}
	return best
}

// knob is a number of machines that costs money.
type knob struct {
	node  int
	field string
}

func (k knob) in(g Graph) *int {
	n := &g.Nodes[k.node]
	switch k.field {
	case "maxReplicas":
		return &n.MaxReplicas
	case "readReplicas":
		return &n.ReadReplicas
	case "shards":
		return &n.Shards
	default:
		return &n.Replicas
	}
}

func knobs(g Graph) (all []knob) {
	for i, n := range g.Nodes {
		if !sizeable(n) {
			continue
		}
		all = append(all, knob{i, "replicas"})
		if n.MaxReplicas > baseReplicas(n) {
			all = append(all, knob{i, "maxReplicas"})
		}
		if n.Kind == Database {
			all = append(all, knob{i, "readReplicas"}, knob{i, "shards"})
		}
	}
	return all
}

// moved changes a knob, or reports false if it can't go there.
func (k knob) moved(g Graph, by int) (Graph, bool) {
	g.Nodes = slices.Clone(g.Nodes)
	at := k.in(g)
	least, most := 1, plenty
	if k.field == "readReplicas" {
		least, most = 0, 100
	}
	*at = max(*at, least) + by
	n := g.Nodes[k.node]
	return g, *at >= least && *at <= most && (n.MaxReplicas == 0 || k.field != "maxReplicas" || n.MaxReplicas >= n.Replicas)
}

// trim takes away whatever a design can do without, then trades expensive replicas for cheap ones.
func (c *search) trim(o Option, best candidate) candidate {
	better := func(g Graph) bool {
		if least := o.cost(g, Report{Profile: c.p}); least >= best.cost && !autoscaled(g) {
			return false // too expensive whatever the test shows
		}
		t := c.try(best.option, o, g)
		if t.ok && t.cost < best.cost-0.005 {
			best.g, best.cost = g, t.cost
			return true
		}
		return false
	}
	for improved := true; improved && !c.spent(); {
		improved = false
		all := knobs(best.g)
		slices.SortStableFunc(all, func(a, b knob) int {
			return cmp.Compare(o.Prices[best.g.Nodes[b.node].ID].Month, o.Prices[best.g.Nodes[a.node].ID].Month)
		})
		for _, k := range all {
			for step := max(1, *k.in(best.g)/4); step > 0; {
				if g, ok := k.moved(best.g, -step); ok && better(g) {
					improved = true
				} else {
					step /= 2
				}
			}
		}
		for _, less := range all {
			for _, more := range all {
				if less == more || o.Prices[best.g.Nodes[less.node].ID].Month == 0 {
					continue
				}
				for _, step := range []int{1, max(1, *less.in(best.g)/8)} {
					g, ok := less.moved(best.g, -step)
					if !ok {
						continue
					}
					if g, ok = more.moved(g, 1); ok && better(g) {
						improved = true
						break
					}
				}
			}
		}
	}
	return best
}

func autoscaled(g Graph) bool {
	return slices.ContainsFunc(g.Nodes, func(n Node) bool { return n.MaxReplicas > baseReplicas(n) })
}

// tidy puts back what the design had wherever changing it saves nothing.
func (c *search) tidy(o Option, best candidate) candidate {
	for i, was := range o.Graph.Nodes {
		fields := []func(n *Node){
			func(n *Node) { *n = was },
			func(n *Node) { n.Replicas, n.MaxReplicas = was.Replicas, was.MaxReplicas },
			func(n *Node) { n.MaxReplicas = was.MaxReplicas },
			func(n *Node) { n.Capacity = was.Capacity },
			func(n *Node) { n.MaxBacklog = was.MaxBacklog },
		}
		for _, restore := range fields {
			g := best.g
			g.Nodes = slices.Clone(g.Nodes)
			if restore(&g.Nodes[i]); g.Nodes[i] == best.g.Nodes[i] {
				continue
			}
			if t := c.try(best.option, o, g); t.ok && t.cost <= best.cost+0.005 {
				best.g, best.cost = g, t.cost
			}
		}
	}
	return best
}

// differences lists the settings that turn one design into another of the same shape.
func differences(from, to Graph) (all []Setting) {
	for i, n := range to.Nodes {
		was := from.Nodes[i]
		for _, f := range []struct {
			field    string
			was, now float64
		}{
			{"replicas", float64(baseReplicas(was)), float64(baseReplicas(n))},
			{"maxReplicas", float64(was.MaxReplicas), float64(n.MaxReplicas)},
			{"readReplicas", float64(was.ReadReplicas), float64(n.ReadReplicas)},
			{"shards", shardsOf(was), shardsOf(n)},
			{"capacity", was.Capacity, n.Capacity},
			{"maxBacklog", was.MaxBacklog, n.MaxBacklog},
		} {
			if f.was != f.now {
				all = append(all, Setting{n.ID, f.field, f.now})
			}
		}
	}
	return all
}

// roundedUp keeps two digits, for limits people set by hand.
func roundedUp(v float64) float64 {
	if v <= 0 {
		return 0
	}
	digits := math.Pow(10, 1-math.Floor(math.Log10(v)))
	return math.Ceil(v*digits-1e-9) / digits
}
