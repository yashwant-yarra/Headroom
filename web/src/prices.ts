// List prices of cloud services, on demand and without free tiers or discounts, from the
// providers' own price lists in December 2026: us-east-1 for AWS and us-central1 for Google Cloud.
// Storage, data transfer out and support plans are not included.
//
// Where a price depends on how a service is used, these assume 5 KB per request, 4 reads to 1
// write, and 730 hours in a month. `basis` says what was priced.

export type Price = {
  month?: number // USD per replica each month
  million?: number // USD per million requests
  basis: string
}

const HOURS = 730
const GB_PER_MILLION = 5 // at 5 KB per request
const hourly = (usd: number) => usd * HOURS
const mix = (read: number, write: number) => 0.8 * read + 0.2 * write

// Typical prices for components that aren't a particular service.
export const typicalMonth = {
  client: 0, loadbalancer: 20, server: 70, cache: 50, database: 200, queue: 10, cdn: 50,
  gateway: 30, ratelimiter: 15, search: 150, storage: 25, external: 100, pubsub: 15,
}

export const prices: Record<string, Price> = {
  'aws.cloudfront': { million: 1, basis: 'HTTPS requests from the US' },
  'aws.route53': { million: 0.4, basis: 'standard queries' },
  'aws.global-accelerator': { month: hourly(0.025), basis: 'one accelerator' },
  'aws.alb': { month: hourly(0.0225), million: 0.008 * GB_PER_MILLION, basis: 'load balancer hours and capacity units at 5 KB per request' },
  'aws.nlb': { month: hourly(0.0225), million: 0.006 * GB_PER_MILLION, basis: 'load balancer hours and capacity units at 5 KB per request' },
  'aws.waf': { month: 5, million: 0.6, basis: 'one web ACL and its requests' },
  'aws.api-gateway': { million: 1, basis: 'HTTP API requests' },
  'aws.appsync': { million: 4, basis: 'GraphQL queries' },
  'aws.ec2': { month: hourly(0.096), basis: 'm6i.large' },
  'aws.ecs-fargate': { month: hourly(2 * 0.04048 + 4 * 0.004445), basis: '2 vCPUs and 4 GB' },
  'aws.eks': { month: hourly(0.096), basis: 'm6i.large nodes, without the $73 a month per cluster' },
  'aws.lambda': { million: 0.2 + 1e6 * 0.05 * 0.5 * 0.0000166667, basis: 'requests of 50 ms at 512 MB' },
  'aws.app-runner': { month: hourly(2 * 0.064 + 4 * 0.007), basis: '2 vCPUs and 4 GB, always active' },
  'aws.elastic-beanstalk': { month: hourly(0.096), basis: 'm6i.large' },
  'aws.lightsail': { month: hourly(0.03225), basis: '4 GB bundle' },
  'aws.step-functions': { million: 1 + 1e6 * 0.05 * 0.0625 * 0.00001667, basis: 'Express workflows of 50 ms at 64 MB' },
  'aws.sagemaker-endpoint': { month: hourly(0.23), basis: 'ml.m5.xlarge' },
  'aws.elasticache-redis': { month: hourly(0.158), basis: 'cache.m7g.large' },
  'aws.elasticache-valkey': { month: hourly(0.1264), basis: 'cache.m7g.large' },
  'aws.elasticache-memcached': { month: hourly(0.158), basis: 'cache.m7g.large' },
  'aws.dax': { month: hourly(0.255), basis: 'dax.r5.large' },
  'aws.rds-postgres': { month: hourly(0.168), basis: 'db.m7g.large in one zone' },
  'aws.rds-mysql': { month: hourly(0.168), basis: 'db.m7g.large in one zone' },
  'aws.aurora': { month: hourly(0.553), basis: 'db.r7g.xlarge' },
  'aws.aurora-serverless': { month: hourly(4 * 0.12), basis: '4 capacity units, always on' },
  'aws.dynamodb': { million: mix(0.125, 0.625), basis: 'on demand, 1 KB items, 4 reads to 1 write' },
  'aws.documentdb': { month: hourly(0.26315), basis: 'db.r6g.large' },
  'aws.memorydb': { month: hourly(0.309), basis: 'db.r6g.large' },
  'aws.keyspaces': { million: mix(0.125, 0.625), basis: 'on demand, 1 KB rows, 4 reads to 1 write' },
  'aws.neptune': { month: hourly(0.3287), basis: 'db.r6g.large' },
  'aws.timestream': { month: hourly(0.12), basis: 'db.influx.medium' },
  'aws.redshift': { month: hourly(0.543), basis: 'ra3.large node' },
  'aws.athena': { million: (1e6 / 1024) * 5, basis: '1 GB scanned per query' },
  'aws.sqs': { million: 3 * 0.4, basis: 'standard queue, 3 requests per message' },
  'aws.sns': { million: 0.5, basis: 'publishes, without deliveries' },
  'aws.eventbridge': { million: 1, basis: 'custom events' },
  'aws.kinesis': { month: hourly(0.015), million: 0.014, basis: 'one shard' },
  'aws.msk': { month: hourly(0.204), basis: 'kafka.m7g.large broker' },
  'aws.amazon-mq': { month: hourly(0.288), basis: 'mq.m5.large in one zone' },
  'aws.s3': { million: mix(0.4, 5), basis: 'requests, 4 reads to 1 write' },
  'aws.efs': { million: GB_PER_MILLION * mix(0.03, 0.06), basis: 'elastic throughput at 5 KB per request' },
  'aws.opensearch': { month: hourly(0.135), basis: 'm7g.large.search' },
  'aws.kendra': { month: hourly(0.32), basis: 'GenAI Enterprise base index' },
  'aws.bedrock': { million: 1e6 * (0.00033 + 0.3 * 0.00275), basis: 'Nova 2 Lite, 1,000 tokens in and 300 out' },
  'aws.ses': { million: 100, basis: 'emails sent' },

  'gcp.cloud-cdn': { million: 0.75, basis: 'cache lookups' },
  'gcp.cloud-load-balancing': { month: hourly(0.025), million: 0.008 * GB_PER_MILLION, basis: 'forwarding rule and data at 5 KB per request' },
  'gcp.cloud-dns': { million: 0.4, basis: 'queries' },
  'gcp.cloud-armor': { month: hourly(0.006849315 + 0.001369863), million: 0.75, basis: 'one policy with one rule, and its requests' },
  'gcp.api-gateway': { million: 3, basis: 'API calls' },
  'gcp.apigee': { month: 3431, million: 20, basis: 'Comprehensive environment and standard proxy calls' },
  'gcp.cloud-endpoints': { million: 3, basis: 'API calls' },
  'gcp.compute-engine': { month: hourly(0.097118), basis: 'n2-standard-2' },
  'gcp.gke': { month: hourly(0.097118), basis: 'n2-standard-2 nodes, without the cluster fee' },
  'gcp.cloud-run': { month: hourly(3600 * (2 * 0.000018 + 4 * 0.000002)), basis: '2 vCPUs and 4 GiB, always on' },
  'gcp.cloud-run-functions': { million: 0.4 + 1e6 * 0.05 * (0.333 * 0.000024 + 0.5 * 0.0000025), basis: 'requests of 50 ms at 512 MiB' },
  'gcp.app-engine': { month: hourly(0.1), basis: 'F2 instance' },
  'gcp.workflows': { million: 1e6 * 5 * (0.01 / 1000), basis: '5 internal steps each' },
  'gcp.vertex-endpoint': { month: hourly(0.2233714), basis: 'n2-standard-4' },
  'gcp.memorystore-redis': { month: hourly(5 * 0.027), basis: '5 GiB, Basic tier' },
  'gcp.memorystore-valkey': { month: hourly(0.1425), basis: 'standard-small node' },
  'gcp.memorystore-memcached': { month: hourly(2 * 0.05 + 5 * 0.0089), basis: '2 vCPUs and 5 GiB' },
  'gcp.cloud-sql-postgres': { month: hourly(2 * 0.0413 + 8 * 0.007), basis: 'Enterprise edition, 2 vCPUs and 8 GiB in one zone' },
  'gcp.cloud-sql-mysql': { month: hourly(2 * 0.0413 + 8 * 0.007), basis: 'Enterprise edition, 2 vCPUs and 8 GiB in one zone' },
  'gcp.alloydb': { month: hourly(4 * 0.06608 + 32 * 0.0112), basis: '4 vCPUs and 32 GiB' },
  'gcp.spanner': { month: hourly(0.9), basis: 'one node, Standard edition' },
  'gcp.firestore': { million: 10 * mix(0.03, 0.09), basis: '4 document reads to 1 write' },
  'gcp.bigtable': { month: hourly(0.65), basis: 'one node, Enterprise edition' },
  'gcp.bigquery': { million: (1e6 / 1024) * 6.25, basis: 'on demand, 1 GiB scanned per query' },
  'gcp.pubsub': { million: 2 * 40 * (GB_PER_MILLION / 1024), basis: 'published and delivered once at 5 KB per message' },
  'gcp.cloud-tasks': { million: 0.4, basis: 'operations' },
  'gcp.eventarc': { million: 2 * 40 * (GB_PER_MILLION / 1024), basis: 'Google events, delivered through Pub/Sub at 5 KB each' },
  'gcp.managed-kafka': { month: hourly(3 * 0.09), basis: '3 vCPUs and 12 GiB' },
  'gcp.cloud-storage': { million: mix(0.4, 5), basis: 'operations in one region, 4 reads to 1 write' },
  'gcp.filestore': { month: hourly(1024 * 0.000342466), basis: '1 TiB, Zonal tier' },
  'gcp.vertex-ai-search': { million: 1500, basis: 'Standard edition queries' },
  'gcp.gemini': { million: 1e6 * (0.0015 + 0.3 * 0.0075), basis: 'Gemini 3.8 Flash, 1,000 tokens in and 300 out' },
  'gcp.translation': { million: 1e6 * 100 * 0.00002, basis: '100 characters per request' },
}
