import fs from 'fs';
import path from 'path';
import {
  parseSentryDsn,
  getInfrastructureReadiness,
  reportErrorToObservability,
  __resetObservabilityCooldownsForTest,
} from '../utils/observability.util';

describe('P1.4 Observability, Infrastructure Readiness & Hardening', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    __resetObservabilityCooldownsForTest();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('parses valid Sentry DSNs and rejects malformed values', () => {
    const valid = parseSentryDsn('https://abc123def456@o12345.ingest.sentry.io/67890');
    expect(valid).toEqual({
      endpointUrl: 'https://o12345.ingest.sentry.io/api/67890/envelope/',
      publicKey: 'abc123def456',
      projectId: '67890',
      dsn: 'https://abc123def456@o12345.ingest.sentry.io/67890',
    });

    expect(parseSentryDsn('')).toBeNull();
    expect(parseSentryDsn('not-a-url')).toBeNull();
    expect(parseSentryDsn('https://missing-key.sentry.io/123')).toBeNull();
  });

  it('reports ACTION_REQUIRED with explicit missing/degraded signals when production config is incomplete', () => {
    const report = getInfrastructureReadiness({
      NODE_ENV: 'production',
      VAULT_MASTER_KEY: 'a'.repeat(64),
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      BACKUP_ENCRYPTION_KEY: 'backup-secret',
    } as any);

    expect(report.overallStatus).toBe('ACTION_REQUIRED');
    const byKey = Object.fromEntries(report.checks.map((c) => [c.key, c]));

    expect(byKey.email?.status).toBe('MISSING');
    expect(byKey.observability?.status).toBe('MISSING');
    expect(byKey.objectStorage?.status).toBe('DEGRADED');
    expect(byKey.offsiteBackups?.status).toBe('DEGRADED');
    expect(byKey.security?.status).toBe('DEGRADED');
    expect(byKey.wildcardTls?.status).toBe('DEGRADED');
  });

  it('reports PRODUCTION_READY when all enterprise infrastructure integrations are configured', () => {
    const report = getInfrastructureReadiness({
      NODE_ENV: 'production',
      RESEND_API_KEY: 're_live_12345',
      AWS_S3_BUCKET_NAME: 'xonit-prod-assets',
      BACKUP_ENCRYPTION_KEY: 'strong-gpg-key',
      BACKUP_S3_URI: 's3://xonit-prod-backups',
      SENTRY_DSN: 'https://pub@o1.ingest.sentry.io/42',
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T00/B00/XXX',
      VAULT_MASTER_KEY: 'a'.repeat(64),
      TURNSTILE_SECRET_KEY: '0x4AAAAAArealProdSecretKey',
      ALLOWED_ORIGINS: 'https://erp.xonitspace.com,https://pos.xonitspace.com',
      WILDCARD_TLS_ENABLED: 'true',
      WILDCARD_DOMAIN: '*.xonitspace.com',
    } as any);

    expect(report.overallStatus).toBe('PRODUCTION_READY');
    expect(report.summary).toEqual({ ready: 6, degraded: 0, missing: 0 });
  });

  it('dispatches 5xx errors to Sentry Envelope API and rate-limits duplicate Slack alerts', async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200 } as any));
    global.fetch = fetchMock as any;

    const env = {
      NODE_ENV: 'production',
      SENTRY_DSN: 'https://pubkey123@sentry.example.com/99',
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T1/B1/S1',
    } as any;

    // 4xx should not alert Sentry/Slack
    await reportErrorToObservability(new Error('Bad input'), { statusCode: 400, path: '/api/v1/pos/orders' }, env);
    expect(fetchMock).not.toHaveBeenCalled();

    // First 500 sends to BOTH Sentry and Slack (2 calls)
    await reportErrorToObservability(
      new Error('DB connection dropped'),
      { statusCode: 500, method: 'POST', path: '/api/v1/pos/orders', tenantId: 't-1' },
      env
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0] as any)[0]).toBe('https://sentry.example.com/api/99/envelope/');
    expect((fetchMock.mock.calls[1] as any)[0]).toBe('https://hooks.slack.com/services/T1/B1/S1');

    // Duplicate 500 within cooldown still sends Sentry event, skips duplicate Slack spam (total 3)
    await reportErrorToObservability(
      new Error('DB connection dropped'),
      { statusCode: 500, method: 'POST', path: '/api/v1/pos/orders', tenantId: 't-1' },
      env
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('ships wildcard Nginx config, TLS provisioning script, and uploads archival in backup script', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const nginxConf = fs.readFileSync(path.join(repoRoot, 'infrastructure/nginx/xonit.conf'), 'utf8');
    const tlsScript = fs.readFileSync(path.join(repoRoot, 'scripts/setup-wildcard-tls.sh'), 'utf8');
    const backupScript = fs.readFileSync(path.join(repoRoot, 'scripts/vps-backup-db.sh'), 'utf8');

    expect(nginxConf).toContain('*.xonitspace.com');
    expect(nginxConf).toContain('X-Content-Type-Options "nosniff"');
    expect(tlsScript).toContain('--dns-cloudflare');
    expect(backupScript).toContain('xonit_uploads_');
  });
});
