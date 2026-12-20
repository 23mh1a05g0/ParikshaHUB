import dotenv from 'dotenv';

dotenv.config();

export interface AppConfig {
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  redisUrl: string;
  s3Endpoint: string;
  s3PublicEndpoint: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3Region: string;
  s3BucketSheets: string;
  s3BucketCards: string;
  s3BucketPhotos: string;
  jwtSecret: string;
  qrSigningSecret: string;
  clockControlEnabled: boolean;
  smsRateLimitPerSec: number;
  smsFallbackAfterSeconds: number;
  defaultJobAttempts: number;
  defaultJobBackoffMs: number;
  services: {
    apiGateway: string;
    identity: string;
    payments: string;
    allocation: string;
    admitcard: string;
    scanning: string;
    scoring: string;
    results: string;
    notifications: string;
    deptGateway: string;
  };
  simulators: {
    payment: string;
    sms: string;
    whatsapp: string;
    scanningHub: string;
    dept: string;
  };
}

function intEnv(key: string, fallback: number): number {
  const val = process.env[key];
  if (!val) return fallback;
  const parsed = Number.parseInt(val, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(): AppConfig {
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://pariksha:pariksha_dev@localhost:5432/parikshahub',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    s3Endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
    s3PublicEndpoint: process.env.S3_PUBLIC_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://localhost:9000',
    s3AccessKey: process.env.S3_ACCESS_KEY ?? 'minioadmin',
    s3SecretKey: process.env.S3_SECRET_KEY ?? 'minioadmin_dev',
    s3Region: process.env.S3_REGION ?? 'us-east-1',
    s3BucketSheets: process.env.S3_BUCKET_SHEETS ?? 'pariksha-sheets',
    s3BucketCards: process.env.S3_BUCKET_CARDS ?? 'pariksha-cards',
    s3BucketPhotos: process.env.S3_BUCKET_PHOTOS ?? 'pariksha-photos',
    jwtSecret: process.env.JWT_SECRET ?? 'dev-jwt-secret-change-in-prod-min-32-chars',
    qrSigningSecret: process.env.QR_SIGNING_SECRET ?? 'dev-qr-secret-change-in-prod-min-32-chars',
    clockControlEnabled: (process.env.CLOCK_CONTROL_ENABLED ?? 'true') === 'true',
    smsRateLimitPerSec: intEnv('SMS_RATE_LIMIT_PER_SEC', 100),
    smsFallbackAfterSeconds: intEnv('SMS_FALLBACK_AFTER_SECONDS', 60),
    defaultJobAttempts: intEnv('DEFAULT_JOB_ATTEMPTS', 5),
    defaultJobBackoffMs: intEnv('DEFAULT_JOB_BACKOFF_MS', 1000),
    services: {
      apiGateway: process.env.API_GATEWAY_URL ?? 'http://localhost:3000',
      identity: process.env.IDENTITY_URL ?? 'http://localhost:3001',
      payments: process.env.PAYMENTS_URL ?? 'http://localhost:3002',
      allocation: process.env.ALLOCATION_URL ?? 'http://localhost:3003',
      admitcard: process.env.ADMITCARD_URL ?? 'http://localhost:3004',
      scanning: process.env.SCANNING_URL ?? 'http://localhost:3005',
      scoring: process.env.SCORING_URL ?? 'http://localhost:3006',
      results: process.env.RESULTS_URL ?? 'http://localhost:3007',
      notifications: process.env.NOTIFICATIONS_URL ?? 'http://localhost:3008',
      deptGateway: process.env.DEPT_GATEWAY_URL ?? 'http://localhost:3009',
    },
    simulators: {
      payment: process.env.SIM_PAYMENT_URL ?? 'http://localhost:4001',
      sms: process.env.SIM_SMS_URL ?? 'http://localhost:4002',
      whatsapp: process.env.SIM_WHATSAPP_URL ?? 'http://localhost:4003',
      scanningHub: process.env.SIM_SCANNING_HUB_URL ?? 'http://localhost:4004',
      dept: process.env.SIM_DEPT_URL ?? 'http://localhost:4005',
    },
  };
}
