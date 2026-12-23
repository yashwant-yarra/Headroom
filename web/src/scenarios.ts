import { edge, type Design, type SysNode } from './design'
import type { Catalog, EngineKind, NodeParams } from './sim'


const COL = 240

export function makeNode(cat: Catalog, kind: EngineKind, id: string, x: number, y: number, over: Partial<NodeParams> = {}): SysNode {
  return { id, type: 'sys', position: { x, y }, data: { ...cat[kind], ...over } }
}

export type Scenario = { id: string; name: string; blurb: string; build: (c: Catalog) => Design }

export const scenarios: Scenario[] = [
  {
    id: 'monolith',
    name: 'Monolith',
    blurb: 'One app server, one database. Push traffic past 300 requests per second and watch the server tip over.',
    build: (c) => ({
      rps: 200,
      nodes: [makeNode(c, 'client', 'users', 0, 80), makeNode(c, 'server', 'app', COL, 80), makeNode(c, 'database', 'db', COL * 2, 80)],
      edges: [edge('users', 'app'), edge('app', 'db')],
    }),
  },
  {
    id: 'mixed-reads-and-writes',
    name: 'Mixed reads and writes',
    blurb: 'Reads use a cache and writes go directly to the database. Change the mix in Traffic to see how it affects the database.',
    build: (c) => ({
      rps: 1000,
      nodes: [
        makeNode(c, 'client', 'users', 0, 125),
        makeNode(c, 'server', 'api', COL, 125, { label: 'Store API', replicas: 5 }),
        makeNode(c, 'cache', 'cache', COL * 2, 20),
        makeNode(c, 'database', 'db', COL * 3, 125, { capacity: 420 }),
      ],
      edges: [edge('users', 'api'), edge('api', 'cache'), edge('api', 'db'), edge('cache', 'db')],
      requestTypes: [
        { id: 'reads', label: 'GET /catalog', weight: 80, routes: [{ from: 'api', to: 'cache' }] },
        { id: 'writes', label: 'POST /orders', weight: 20, writes: true, routes: [{ from: 'api', to: 'db' }] },
      ],
    }),
  },
  {
    id: 'read-heavy-cache',
    name: 'Read-heavy with cache',
    blurb: 'Three servers behind a load balancer, with a cache that answers 80% of reads. Delete the cache and see what the database does.',
    build: (c) => ({
      rps: 800,
      nodes: [
        makeNode(c, 'client', 'users', 0, 160),
        makeNode(c, 'loadbalancer', 'lb', COL, 160),
        makeNode(c, 'server', 'app-1', COL * 2, 20, { label: 'App Server 1' }),
        makeNode(c, 'server', 'app-2', COL * 2, 160, { label: 'App Server 2' }),
        makeNode(c, 'server', 'app-3', COL * 2, 300, { label: 'App Server 3' }),
        makeNode(c, 'cache', 'cache', COL * 3, 160),
        makeNode(c, 'database', 'db', COL * 4, 160),
      ],
      edges: [
        edge('users', 'lb'),
        edge('lb', 'app-1'), edge('lb', 'app-2'), edge('lb', 'app-3'),
        edge('app-1', 'cache'), edge('app-2', 'cache'), edge('app-3', 'cache'),
        edge('cache', 'db'),
      ],
    }),
  },
  {
    id: 'queueable-orders',
    name: 'Checkout with queueable orders',
    blurb: '75% of orders get a response when the queue accepts them. The remaining orders wait for the shared workers. Compare both paths in Traffic.',
    build: (c) => ({
      rps: 400,
      nodes: [
        makeNode(c, 'client', 'shoppers', 0, 120, { label: 'Shoppers' }),
        makeNode(c, 'server', 'api', COL, 120, { label: 'Order API', replicas: 4 }),
        makeNode(c, 'queue', 'orders', COL * 2, 220, { label: 'Order Queue', capacity: 200, maxBacklog: 800 }),
        makeNode(c, 'server', 'workers', COL * 3, 120, { label: 'Workers', replicas: 2 }),
        makeNode(c, 'database', 'db', COL * 4, 120),
      ],
      edges: [edge('shoppers', 'api'), edge('api', 'workers'), edge('api', 'orders'), edge('orders', 'workers'), edge('workers', 'db')],
      requestTypes: [{
        id: 'checkout', label: 'POST /orders', weight: 100, writes: true, routes: [{ from: 'api', to: 'workers' }],
        queueableShare: 0.75, queueRoutes: [{ from: 'api', to: 'orders' }],
      }],
    }),
  },
  {
    id: 'flash-sale',
    name: 'Flash sale with queue',
    blurb: 'Orders go into a queue and workers drain it at their own pace. Hit Spike: nothing drops, but orders wait.',
    build: (c) => ({
      rps: 400,
      nodes: [
        makeNode(c, 'client', 'shoppers', 0, 100, { label: 'Shoppers' }),
        makeNode(c, 'loadbalancer', 'lb', COL, 100),
        makeNode(c, 'server', 'api', COL * 2, 100, { label: 'Order API', replicas: 6 }),
        makeNode(c, 'queue', 'orders', COL * 3, 100, { label: 'Order Queue', capacity: 450 }),
        makeNode(c, 'server', 'workers', COL * 4, 100, { label: 'Workers', replicas: 2 }),
        makeNode(c, 'database', 'db', COL * 5, 100),
      ],
      edges: [edge('shoppers', 'lb'), edge('lb', 'api'), edge('api', 'orders'), edge('orders', 'workers'), edge('workers', 'db')],
    }),
  },
  {
    id: 'hot-shard',
    name: 'Split database with a hot shard',
    blurb: 'Four shards could take 2,000 req/s, but one customer sends half the traffic to one of them. Select the database to compare the shards.',
    build: (c) => ({
      rps: 900,
      nodes: [
        makeNode(c, 'client', 'users', 0, 80),
        makeNode(c, 'server', 'app', COL, 80, { replicas: 6 }),
        makeNode(c, 'database', 'db', COL * 2, 80, { label: 'Orders', shards: 4, hotShare: 0.5 }),
      ],
      edges: [edge('users', 'app'), edge('app', 'db')],
    }),
  },
]
