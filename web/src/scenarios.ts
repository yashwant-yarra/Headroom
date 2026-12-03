import { edge, type Design, type SysNode } from './design'
import type { Kind, NodeParams } from './sim'

type Catalog = Record<Kind, NodeParams>

const COL = 240

export function makeNode(cat: Catalog, kind: Kind, id: string, x: number, y: number, over: Partial<NodeParams> = {}): SysNode {
  return { id, type: 'sys', position: { x, y }, data: { ...cat[kind], ...over } }
}

export type Scenario = { name: string; blurb: string; build: (c: Catalog) => Design }

export const scenarios: Scenario[] = [
  {
    name: 'Monolith',
    blurb: 'One app server, one database. Push traffic past 300 requests per second and watch the server tip over.',
    build: (c) => ({
      rps: 200,
      nodes: [makeNode(c, 'client', 'users', 0, 80), makeNode(c, 'server', 'app', COL, 80), makeNode(c, 'database', 'db', COL * 2, 80)],
      edges: [edge('users', 'app'), edge('app', 'db')],
    }),
  },
  {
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
]
