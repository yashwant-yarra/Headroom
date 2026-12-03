import type { Kind, NodeParams } from './sim'

// Cloud services as presets of the simulator's component kinds. Capacities are
// rough per-instance figures from public quotas and typical sizing, meant as a
// starting point: tune them to the setup being modeled.

export type Provider = 'gcp' | 'aws' | 'azure'
export type Category = 'Edge and networking' | 'Compute' | 'Caching' | 'Databases' | 'Messaging' | 'Storage' | 'Search' | 'AI and external' | 'Groups'
export type Service = { id: string; provider: Provider; category: Category; label: string; kind: Kind | 'group'; params: Partial<NodeParams> }

export const providers: { id: Provider; name: string; short: string }[] = [
  { id: 'gcp', name: 'Google Cloud', short: 'GCP' },
  { id: 'aws', name: 'AWS', short: 'AWS' },
  { id: 'azure', name: 'Azure', short: 'Azure' },
]

export const categories: Category[] = ['Edge and networking', 'Compute', 'Caching', 'Databases', 'Messaging', 'Storage', 'Search', 'AI and external', 'Groups']

// [slug, name, kind, capacity req/s per instance, latency ms, extra params]
type Row = [string, string, Kind | 'group', number, number, Partial<NodeParams>?]

const groupSize = { width: 420, height: 260 }
const hit = (hitRate: number) => ({ hitRate })
const buffer = (maxBacklog: number) => ({ maxBacklog })

const rows: Record<Provider, Partial<Record<Category, Row[]>>> = {
  gcp: {
    'Edge and networking': [
      ['cloud-cdn', 'Cloud CDN', 'cdn', 100000, 15, hit(0.9)],
      ['cloud-load-balancing', 'Cloud Load Balancing', 'loadbalancer', 100000, 2],
      ['cloud-dns', 'Cloud DNS', 'loadbalancer', 100000, 1],
      ['cloud-armor', 'Cloud Armor', 'ratelimiter', 10000, 1, buffer(1)],
      ['api-gateway', 'API Gateway', 'gateway', 10000, 10],
      ['apigee', 'Apigee', 'gateway', 5000, 15],
      ['cloud-endpoints', 'Cloud Endpoints', 'gateway', 5000, 10],
    ],
    Compute: [
      ['compute-engine', 'Compute Engine', 'server', 300, 20],
      ['gke', 'Google Kubernetes Engine', 'server', 300, 20],
      ['cloud-run', 'Cloud Run', 'server', 250, 25],
      ['cloud-run-functions', 'Cloud Run functions', 'server', 500, 50],
      ['app-engine', 'App Engine', 'server', 200, 25],
      ['workflows', 'Workflows', 'server', 1000, 50],
      ['vertex-endpoint', 'Vertex AI endpoint', 'server', 100, 100],
    ],
    Caching: [
      ['memorystore-redis', 'Memorystore for Redis', 'cache', 50000, 1, hit(0.8)],
      ['memorystore-valkey', 'Memorystore for Valkey', 'cache', 50000, 1, hit(0.8)],
      ['memorystore-memcached', 'Memorystore for Memcached', 'cache', 50000, 1, hit(0.8)],
    ],
    Databases: [
      ['cloud-sql-postgres', 'Cloud SQL for PostgreSQL', 'database', 1500, 10],
      ['cloud-sql-mysql', 'Cloud SQL for MySQL', 'database', 1500, 10],
      ['alloydb', 'AlloyDB', 'database', 5000, 8],
      ['spanner', 'Spanner', 'database', 10000, 10],
      ['firestore', 'Firestore', 'database', 10000, 15],
      ['bigtable', 'Bigtable', 'database', 10000, 6],
      ['bigquery', 'BigQuery', 'database', 100, 1500],
    ],
    Messaging: [
      ['pubsub', 'Pub/Sub', 'pubsub', 50000, 30, buffer(1e7)],
      ['cloud-tasks', 'Cloud Tasks', 'queue', 500, 20, buffer(1e7)],
      ['eventarc', 'Eventarc', 'pubsub', 5000, 50, buffer(1e6)],
      ['managed-kafka', 'Managed Service for Apache Kafka', 'pubsub', 20000, 10, buffer(1e7)],
    ],
    Storage: [
      ['cloud-storage', 'Cloud Storage', 'storage', 5000, 30],
      ['filestore', 'Filestore', 'storage', 3000, 5],
    ],
    Search: [['vertex-ai-search', 'Vertex AI Search', 'search', 100, 200]],
    'AI and external': [
      ['gemini', 'Gemini API on Vertex AI', 'external', 50, 1500],
      ['identity-platform', 'Identity Platform', 'external', 200, 50],
      ['translation', 'Cloud Translation', 'external', 100, 150],
    ],
    Groups: [
      ['project', 'Project', 'group', 0, 0],
      ['region', 'Region', 'group', 0, 0],
      ['zone', 'Zone', 'group', 0, 0],
      ['vpc', 'VPC network', 'group', 0, 0],
      ['subnet', 'Subnet', 'group', 0, 0],
    ],
  },
  aws: {
    'Edge and networking': [
      ['cloudfront', 'Amazon CloudFront', 'cdn', 100000, 15, hit(0.9)],
      ['route53', 'Amazon Route 53', 'loadbalancer', 100000, 1],
      ['global-accelerator', 'AWS Global Accelerator', 'loadbalancer', 100000, 2],
      ['alb', 'Application Load Balancer', 'loadbalancer', 50000, 2],
      ['nlb', 'Network Load Balancer', 'loadbalancer', 100000, 1],
      ['waf', 'AWS WAF', 'ratelimiter', 10000, 1, buffer(1)],
      ['api-gateway', 'Amazon API Gateway', 'gateway', 10000, 10],
      ['appsync', 'AWS AppSync', 'gateway', 5000, 20],
    ],
    Compute: [
      ['ec2', 'Amazon EC2', 'server', 300, 20],
      ['ecs-fargate', 'Amazon ECS on Fargate', 'server', 250, 20],
      ['eks', 'Amazon EKS', 'server', 300, 20],
      ['lambda', 'AWS Lambda', 'server', 1000, 50],
      ['app-runner', 'AWS App Runner', 'server', 200, 25],
      ['elastic-beanstalk', 'AWS Elastic Beanstalk', 'server', 300, 20],
      ['lightsail', 'Amazon Lightsail', 'server', 150, 25],
      ['step-functions', 'AWS Step Functions', 'server', 2000, 50],
      ['sagemaker-endpoint', 'SageMaker endpoint', 'server', 100, 100],
    ],
    Caching: [
      ['elasticache-redis', 'ElastiCache for Redis', 'cache', 50000, 1, hit(0.8)],
      ['elasticache-valkey', 'ElastiCache for Valkey', 'cache', 50000, 1, hit(0.8)],
      ['elasticache-memcached', 'ElastiCache for Memcached', 'cache', 50000, 1, hit(0.8)],
      ['dax', 'DynamoDB Accelerator (DAX)', 'cache', 30000, 1, hit(0.85)],
    ],
    Databases: [
      ['rds-postgres', 'RDS for PostgreSQL', 'database', 1500, 10],
      ['rds-mysql', 'RDS for MySQL', 'database', 1500, 10],
      ['aurora', 'Amazon Aurora', 'database', 5000, 8],
      ['aurora-serverless', 'Aurora Serverless', 'database', 3000, 10],
      ['dynamodb', 'Amazon DynamoDB', 'database', 40000, 8],
      ['documentdb', 'Amazon DocumentDB', 'database', 3000, 10],
      ['memorydb', 'Amazon MemoryDB', 'database', 50000, 2],
      ['keyspaces', 'Amazon Keyspaces', 'database', 3000, 10],
      ['neptune', 'Amazon Neptune', 'database', 2000, 20],
      ['timestream', 'Amazon Timestream', 'database', 1000, 30],
      ['redshift', 'Amazon Redshift', 'database', 50, 500],
      ['athena', 'Amazon Athena', 'database', 20, 2000],
    ],
    Messaging: [
      ['sqs', 'Amazon SQS', 'queue', 3000, 20, buffer(1e7)],
      ['sns', 'Amazon SNS', 'pubsub', 30000, 30, buffer(1e6)],
      ['eventbridge', 'Amazon EventBridge', 'pubsub', 10000, 50, buffer(1e6)],
      ['kinesis', 'Kinesis Data Streams', 'pubsub', 1000, 70, buffer(1e7)],
      ['msk', 'Amazon MSK (Kafka)', 'pubsub', 20000, 10, buffer(1e7)],
      ['amazon-mq', 'Amazon MQ', 'queue', 2000, 10, buffer(1e6)],
    ],
    Storage: [
      ['s3', 'Amazon S3', 'storage', 5500, 30],
      ['efs', 'Amazon EFS', 'storage', 3000, 5],
    ],
    Search: [
      ['opensearch', 'Amazon OpenSearch Service', 'search', 1000, 30],
      ['kendra', 'Amazon Kendra', 'search', 50, 200],
    ],
    'AI and external': [
      ['bedrock', 'Amazon Bedrock', 'external', 50, 1500],
      ['cognito', 'Amazon Cognito', 'external', 120, 50],
      ['ses', 'Amazon SES', 'external', 14, 100],
    ],
    Groups: [
      ['account', 'Account', 'group', 0, 0],
      ['region', 'Region', 'group', 0, 0],
      ['az', 'Availability Zone', 'group', 0, 0],
      ['vpc', 'VPC', 'group', 0, 0],
      ['subnet', 'Subnet', 'group', 0, 0],
    ],
  },
  azure: {
    'Edge and networking': [
      ['front-door', 'Azure Front Door', 'cdn', 100000, 15, hit(0.9)],
      ['application-gateway', 'Application Gateway', 'loadbalancer', 20000, 3],
      ['load-balancer', 'Azure Load Balancer', 'loadbalancer', 100000, 1],
      ['traffic-manager', 'Traffic Manager', 'loadbalancer', 100000, 1],
      ['dns', 'Azure DNS', 'loadbalancer', 100000, 1],
      ['waf', 'Azure Web Application Firewall', 'ratelimiter', 10000, 1, buffer(1)],
      ['api-management', 'API Management', 'gateway', 5000, 10],
    ],
    Compute: [
      ['vm', 'Virtual Machines', 'server', 300, 20],
      ['vmss', 'Virtual Machine Scale Sets', 'server', 300, 20, { replicas: 3 }],
      ['aks', 'Azure Kubernetes Service', 'server', 300, 20],
      ['app-service', 'App Service', 'server', 250, 25],
      ['functions', 'Azure Functions', 'server', 500, 50],
      ['container-apps', 'Container Apps', 'server', 250, 25],
      ['container-instances', 'Container Instances', 'server', 150, 25],
      ['logic-apps', 'Logic Apps', 'server', 300, 100],
      ['ml-endpoint', 'Azure Machine Learning endpoint', 'server', 100, 100],
    ],
    Caching: [
      ['redis', 'Azure Cache for Redis', 'cache', 50000, 1, hit(0.8)],
      ['managed-redis', 'Azure Managed Redis', 'cache', 50000, 1, hit(0.8)],
    ],
    Databases: [
      ['sql-database', 'Azure SQL Database', 'database', 2000, 10],
      ['postgres', 'Azure Database for PostgreSQL', 'database', 1500, 10],
      ['mysql', 'Azure Database for MySQL', 'database', 1500, 10],
      ['cosmos-db', 'Azure Cosmos DB', 'database', 10000, 10],
      ['table-storage', 'Table Storage', 'database', 2000, 15],
      ['synapse', 'Azure Synapse Analytics', 'database', 50, 1000],
      ['data-explorer', 'Azure Data Explorer', 'database', 200, 200],
    ],
    Messaging: [
      ['service-bus-queue', 'Service Bus queue', 'queue', 2000, 20, buffer(1e7)],
      ['service-bus-topic', 'Service Bus topic', 'pubsub', 2000, 20, buffer(1e7)],
      ['storage-queues', 'Queue Storage', 'queue', 2000, 20, buffer(1e7)],
      ['event-hubs', 'Event Hubs', 'pubsub', 1000, 50, { maxBacklog: 1e7, replicas: 4 }],
      ['event-grid', 'Event Grid', 'pubsub', 5000, 50, buffer(1e6)],
    ],
    Storage: [
      ['blob-storage', 'Blob Storage', 'storage', 5000, 30],
      ['files', 'Azure Files', 'storage', 3000, 5],
    ],
    Search: [['ai-search', 'Azure AI Search', 'search', 500, 50]],
    'AI and external': [
      ['openai', 'Azure OpenAI', 'external', 50, 1500],
      ['entra-id', 'Microsoft Entra ID', 'external', 200, 50],
      ['communication-email', 'Communication Services email', 'external', 10, 200],
    ],
    Groups: [
      ['subscription', 'Subscription', 'group', 0, 0],
      ['resource-group', 'Resource group', 'group', 0, 0],
      ['region', 'Region', 'group', 0, 0],
      ['az', 'Availability zone', 'group', 0, 0],
      ['vnet', 'Virtual network', 'group', 0, 0],
      ['subnet', 'Subnet', 'group', 0, 0],
    ],
  },
}

export const services: Service[] = providers.flatMap(({ id: provider }) =>
  categories.flatMap((category) =>
    (rows[provider][category] ?? []).map(([slug, label, kind, capacity, latencyMs, extra]) => ({
      id: `${provider}.${slug}`,
      provider,
      category,
      label,
      kind,
      params: kind === 'group' ? { label, ...groupSize } : { label, capacity, latencyMs, replicas: 1, ...extra },
    })),
  ),
)

export const serviceById = new Map(services.map((s) => [s.id, s]))
export const providerOf = (service?: string) => providers.find((p) => service?.startsWith(p.id + '.'))
