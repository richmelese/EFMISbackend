const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : v.toLowerCase() === 'true');
const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export interface AppConfig {
  env: string;
  port: number;
  corsOrigins: string[];
  db: { host: string; port: number; username: string; password: string; database: string; migrationsRun: boolean; seedOnStart: boolean };
  jwt: { secret: string; expiresIn: string };
  /** HMAC key for electronic signatures (separate from the JWT secret; replaced by government PKI later). */
  signatures: { secret: string };
  sessionIdleMinutes: number;
  /** Concurrent signed-in sessions per user; the oldest is ended when a new one would exceed it. */
  sessionMaxPerUser: number;
  /** Roles (base role or role id) that sign in with password + one-time code. Roles holding user, role or unit administration always do. */
  mfaRoles: string[];
  demoMode: boolean;
  /** Web sign-in for UNION and PC users (MoA decision 2: off until confirmed; the accounts can be created either way). */
  unionPcLoginEnabled: boolean;
  maxUploadBytes: number;
  /** Farmer document image checks (REQ-1.1-002 / -005) */
  documents: DocumentChecksConfig;
  /** MinIO (S3 API) holding every uploaded file — the only file storage (no local filesystem). */
  storage: {
    endPoint: string;
    port: number;
    useSSL: boolean;
    accessKey: string;
    secretKey: string;
    region: string;
    buckets: { farmerDocuments: string; driverDocuments: string; deliveryProofs: string };
    /** Write-once retention (GOVERNANCE mode); only takes effect on buckets created with it */
    objectLock: boolean;
    /** Attempts to reach MinIO on start before refusing to start (it may still be booting) */
    connectAttempts: number;
  };
  schedulerEnabled: boolean;
  kebeleEscalationDays: number;
  integrations: { nsisUrl: string; eabcUrl: string; ussdGatewayKey: string };
  /** National registries (REQ-1.1-003, REQ-1.5-003): an empty url uses the simulated registry */
  registries: Record<'fayda' | 'nrlais' | 'ati', RegistryConfig>;
  redisUrl: string;
  logistics: {
    traccar: { url: string; user: string; password: string; webhookSecret: string; pollSeconds: number };
    routingProviderUrl: string;
  };
}

export interface DocumentChecksConfig {
  /** Minimum resolution (longer side × shorter side), REQ-1.1-005: 800 × 600 */
  minWidth: number;
  minHeight: number;
  /** Mean brightness 0–255 below which an image is "too dark", above which "too bright" */
  minBrightness: number;
  maxBrightness: number;
  /** Sharpness (variance of the Laplacian on a ≤1024 px greyscale copy) below which an image is "blurry" */
  minSharpness: number;
}

export interface RegistryConfig {
  url: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
  /** Simulated registry only: answer "unavailable" to every call */
  simulateOutage: boolean;
}

const registry = (prefix: string): RegistryConfig => ({
  url: process.env[`${prefix}_API_URL`] || '',
  tokenUrl: process.env[`${prefix}_TOKEN_URL`] || '',
  clientId: process.env[`${prefix}_CLIENT_ID`] || '',
  clientSecret: process.env[`${prefix}_CLIENT_SECRET`] || '',
  timeoutMs: num(process.env[`${prefix}_TIMEOUT_MS`], 8000),
  simulateOutage: bool(process.env[`${prefix}_SIMULATE_OUTAGE`], false)
});

export default (): AppConfig => {
  const cfg: AppConfig = {
    env: process.env.NODE_ENV || 'development',
    port: num(process.env.PORT, 4000),
    corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:3000').split(',').map(s => s.trim()).filter(Boolean),
    db: {
      host: process.env.DB_HOST || 'localhost',
      port: num(process.env.DB_PORT, 55433),
      username: process.env.DB_USERNAME || 'efmis',
      password: process.env.DB_PASSWORD || 'efmis_dev_password',
      database: process.env.DB_NAME || 'efmis',
      migrationsRun: bool(process.env.DB_MIGRATIONS_RUN, true),
      seedOnStart: bool(process.env.DB_SEED_ON_START, true)
    },
    jwt: { secret: process.env.JWT_SECRET || 'change-me-efmis-dev-secret', expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    signatures: { secret: process.env.SIGNATURE_SECRET || 'change-me-efmis-dev-signature-secret' },
    sessionIdleMinutes: num(process.env.SESSION_IDLE_MINUTES, 15),
    sessionMaxPerUser: num(process.env.SESSION_MAX_PER_USER, 3),
    mfaRoles: (process.env.MFA_ROLES || 'ADMIN,AUDITOR,MOA,FTWG,ATI,PMO,REGIONAL_BUREAU_HEAD,FTWG_CHAIR,MOA_STATE_MINISTER')
      .split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
    demoMode: bool(process.env.DEMO_MODE, true),
    unionPcLoginEnabled: bool(process.env.UNION_PC_LOGIN_ENABLED, false),
    maxUploadBytes: num(process.env.MAX_UPLOAD_MB, 5) * 1024 * 1024,
    documents: {
      minWidth: num(process.env.DOC_MIN_WIDTH, 800),
      minHeight: num(process.env.DOC_MIN_HEIGHT, 600),
      minBrightness: num(process.env.DOC_MIN_BRIGHTNESS, 40),
      maxBrightness: num(process.env.DOC_MAX_BRIGHTNESS, 225),
      minSharpness: num(process.env.DOC_MIN_SHARPNESS, 40)
    },
    schedulerEnabled: bool(process.env.SCHEDULER_ENABLED, true),
    kebeleEscalationDays: num(process.env.KEBELE_ESCALATION_DAYS, 7),
    registries: { fayda: registry('FAYDA'), nrlais: registry('NRLAIS'), ati: registry('ATI') },
    integrations: {
      nsisUrl: process.env.NSIS_API_URL || '',
      eabcUrl: process.env.EABC_API_URL || '',
      ussdGatewayKey: process.env.USSD_GATEWAY_KEY || ''
    },
    storage: {
      endPoint: process.env.MINIO_ENDPOINT || 'localhost',
      port: num(process.env.MINIO_PORT, 59010),
      useSSL: bool(process.env.MINIO_USE_SSL, false),
      accessKey: process.env.MINIO_ACCESS_KEY || 'efmis-minio',
      secretKey: process.env.MINIO_SECRET_KEY || 'efmis_minio_dev_password',
      region: process.env.MINIO_REGION || 'us-east-1',
      buckets: {
        farmerDocuments: process.env.MINIO_BUCKET_FARMER_DOCUMENTS || 'efmis-farmer-documents',
        driverDocuments: process.env.MINIO_BUCKET_DRIVER_DOCUMENTS || 'efmis-driver-documents',
        deliveryProofs: process.env.MINIO_BUCKET_DELIVERY_PROOFS || 'efmis-delivery-proofs'
      },
      objectLock: bool(process.env.MINIO_OBJECT_LOCK, true),
      connectAttempts: num(process.env.MINIO_CONNECT_ATTEMPTS, 10)
    },
    redisUrl: process.env.REDIS_URL || '',
    logistics: {
      traccar: {
        url: process.env.TRACCAR_URL || '',
        user: process.env.TRACCAR_USER || '',
        password: process.env.TRACCAR_PASSWORD || '',
        webhookSecret: process.env.TRACCAR_WEBHOOK_SECRET || '',
        pollSeconds: num(process.env.TRACCAR_POLL_SECONDS, 30)
      },
      routingProviderUrl: process.env.ROUTING_PROVIDER_URL || ''
    }
  };
  for (const [name, r] of Object.entries(cfg.registries)) {
    if (r.url && !(r.tokenUrl && r.clientId && r.clientSecret)) {
      throw new Error(`${name.toUpperCase()}_TOKEN_URL, _CLIENT_ID and _CLIENT_SECRET are required with ${name.toUpperCase()}_API_URL`);
    }
  }
  if (cfg.env === 'production') {
    if (cfg.jwt.secret === 'change-me-efmis-dev-secret') throw new Error('JWT_SECRET must be set in production');
    if (cfg.jwt.secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters in production');
    if (cfg.signatures.secret === 'change-me-efmis-dev-signature-secret') throw new Error('SIGNATURE_SECRET must be set in production');
    if (cfg.signatures.secret.length < 32) throw new Error('SIGNATURE_SECRET must be at least 32 characters in production');
    if (cfg.signatures.secret === cfg.jwt.secret) throw new Error('SIGNATURE_SECRET must differ from JWT_SECRET');
    // Seeding creates demo accounts with a published password — never in production (create the first admin with create-admin).
    if (cfg.db.seedOnStart) throw new Error('DB_SEED_ON_START must be false in production');
    if (cfg.corsOrigins.includes('*')) throw new Error('CORS_ORIGINS must list explicit origins in production');
    if (cfg.demoMode) throw new Error('DEMO_MODE must be false in production');
    if (cfg.storage.secretKey === 'efmis_minio_dev_password') throw new Error('MINIO_SECRET_KEY must be set in production (a dedicated access key, not the dev default)');
    if (!cfg.storage.useSSL) throw new Error('MINIO_USE_SSL must be true in production');
    if (!cfg.logistics.traccar.webhookSecret || cfg.logistics.traccar.webhookSecret === 'change-me-traccar-secret') throw new Error('TRACCAR_WEBHOOK_SECRET must be set in production');
  }
  return cfg;
};
