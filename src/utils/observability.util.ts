import crypto from 'crypto';
import { logger } from './logger';

export type ReadinessLevel = 'READY' | 'DEGRADED' | 'MISSING';

export interface InfrastructureCheckItem {
  key: 'email' | 'objectStorage' | 'offsiteBackups' | 'observability' | 'security' | 'wildcardTls';
  label: string;
  status: ReadinessLevel;
  provider: string;
  detail: string;
  envHints: string[];
}

export interface InfrastructureReadinessReport {
  overallStatus: 'PRODUCTION_READY' | 'ACTION_REQUIRED';
  checks: InfrastructureCheckItem[];
  summary: {
    ready: number;
    degraded: number;
    missing: number;
  };
}

export interface ParsedSentryDsn {
  endpointUrl: string;
  publicKey: string;
  projectId: string;
  dsn: string;
}

export interface ErrorReportContext {
  statusCode?: number;
  method?: string;
  path?: string;
  tenantId?: string | null;
  userId?: string | null;
  errorCode?: string;
  fatal?: boolean;
}

const SLACK_COOLDOWN_MS = 60_000;
const recentSlackFingerprints = new Map<string, number>();

/**
 * Parses a standard Sentry DSN (`https://<publicKey>@<host>/<projectId>`) into an HTTP Envelope ingest URL.
 */
export function parseSentryDsn(rawDsn?: string | null): ParsedSentryDsn | null {
  const dsn = rawDsn?.trim();
  if (!dsn) return null;

  try {
    const parsed = new URL(dsn);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.username) {
      return null;
    }
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const projectId = pathParts.pop();
    if (!projectId) {
      return null;
    }
    const prefix = pathParts.length > 0 ? `/${pathParts.join('/')}` : '';
    const endpointUrl = `${parsed.protocol}//${parsed.host}${prefix}/api/${projectId}/envelope/`;

    return {
      endpointUrl,
      publicKey: parsed.username,
      projectId,
      dsn,
    };
  } catch {
    return null;
  }
}

/**
 * Evaluates production readiness for external services, backups, observability, security, and wildcard TLS.
 * Returns structured status metadata without exposing sensitive secret values.
 */
export function getInfrastructureReadiness(env: NodeJS.ProcessEnv = process.env): InfrastructureReadinessReport {
  const isProd = env.NODE_ENV === 'production';

  const hasResend = Boolean(env.RESEND_API_KEY?.trim());
  const hasSmtp = Boolean(env.SMTP_HOST?.trim());
  const emailCheck: InfrastructureCheckItem = hasResend
    ? {
        key: 'email',
        label: 'Transactional Email',
        status: 'READY',
        provider: 'Resend API',
        detail: 'Transactional OTP, password reset, and billing emails active via Resend.',
        envHints: ['RESEND_API_KEY', 'EMAIL_FROM'],
      }
    : hasSmtp
      ? {
          key: 'email',
          label: 'Transactional Email',
          status: 'READY',
          provider: `SMTP (${env.SMTP_HOST?.trim()})`,
          detail: 'Transactional emails active via configured SMTP relay.',
          envHints: ['SMTP_HOST', 'SMTP_USER', 'EMAIL_FROM'],
        }
      : {
          key: 'email',
          label: 'Transactional Email',
          status: 'MISSING',
          provider: 'Not Configured',
          detail: 'Password reset OTPs & SaaS invoice notices cannot be delivered externally.',
          envHints: ['RESEND_API_KEY', 'SMTP_HOST', 'EMAIL_FROM'],
        };

  const hasS3Storage = Boolean(env.AWS_S3_BUCKET_NAME?.trim());
  const hasCloudinary = Boolean(
    env.CLOUDINARY_URL?.trim() ||
      (env.CLOUDINARY_CLOUD_NAME?.trim() && env.CLOUDINARY_API_KEY?.trim() && env.CLOUDINARY_API_SECRET?.trim())
  );
  const objectStorageCheck: InfrastructureCheckItem = hasS3Storage
    ? {
        key: 'objectStorage',
        label: 'Media & Asset Storage',
        status: 'READY',
        provider: `S3 Bucket (${env.AWS_S3_BUCKET_NAME?.trim()})`,
        detail: 'Cloud object storage configured for media and document assets.',
        envHints: ['AWS_S3_BUCKET_NAME', 'AWS_REGION'],
      }
    : hasCloudinary
      ? {
          key: 'objectStorage',
          label: 'Media & Asset Storage',
          status: 'READY',
          provider: 'Cloudinary CDN',
          detail: 'Cloudinary media CDN configured for tenant uploads.',
          envHints: ['CLOUDINARY_URL'],
        }
      : {
          key: 'objectStorage',
          label: 'Media & Asset Storage',
          status: 'DEGRADED',
          provider: 'Local VPS Disk (/uploads)',
          detail: 'Uploads stored in tenant-jailed local disk; snapshot archival required until S3/Cloudinary is set.',
          envHints: ['AWS_S3_BUCKET_NAME', 'CLOUDINARY_URL'],
        };

  const hasBackupKey = Boolean(env.BACKUP_ENCRYPTION_KEY?.trim());
  const hasOffsiteUri = Boolean(env.BACKUP_S3_URI?.trim() || env.AWS_S3_BUCKET_NAME?.trim());
  const offsiteBackupsCheck: InfrastructureCheckItem =
    hasBackupKey && hasOffsiteUri
      ? {
          key: 'offsiteBackups',
          label: 'Encrypted Off-Site Backups',
          status: 'READY',
          provider: 'AES-256 GPG + Off-Site S3/R2',
          detail: 'PostgreSQL & /uploads snapshots encrypted and replicated off-site.',
          envHints: ['BACKUP_ENCRYPTION_KEY', 'BACKUP_S3_URI'],
        }
      : hasBackupKey
        ? {
            key: 'offsiteBackups',
            label: 'Encrypted Off-Site Backups',
            status: 'DEGRADED',
            provider: 'Local Encrypted Disk Only',
            detail: 'Local AES-256 encrypted DB & /uploads backups active; configure BACKUP_S3_URI for off-site disaster recovery.',
            envHints: ['BACKUP_S3_URI', 'AWS_S3_BUCKET_NAME'],
          }
        : {
            key: 'offsiteBackups',
            label: 'Encrypted Off-Site Backups',
            status: 'MISSING',
            provider: 'Unencrypted Local Only',
            detail: 'Set BACKUP_ENCRYPTION_KEY and BACKUP_S3_URI for encrypted off-site recovery.',
            envHints: ['BACKUP_ENCRYPTION_KEY', 'BACKUP_S3_URI'],
          };

  const hasSentry = Boolean(parseSentryDsn(env.SENTRY_DSN));
  const hasSlack = Boolean(env.SLACK_WEBHOOK_URL?.trim());
  const hasLoki = Boolean(env.LOKI_HOST?.trim());
  const configuredObs = [
    hasSentry ? 'Sentry' : null,
    hasSlack ? 'Slack' : null,
    hasLoki ? 'Loki' : null,
  ].filter(Boolean) as string[];

  const observabilityCheck: InfrastructureCheckItem =
    hasSentry && (hasSlack || hasLoki)
      ? {
          key: 'observability',
          label: 'Error Tracking & Alerting',
          status: 'READY',
          provider: configuredObs.join(' + '),
          detail: 'Exception capture, log shipping, and real-time operational alerting active.',
          envHints: ['SENTRY_DSN', 'SLACK_WEBHOOK_URL', 'LOKI_HOST'],
        }
      : configuredObs.length > 0
        ? {
            key: 'observability',
            label: 'Error Tracking & Alerting',
            status: 'DEGRADED',
            provider: `${configuredObs.join(' + ')} (Partial)`,
            detail: `Active: ${configuredObs.join(', ')}. Configure remaining SENTRY_DSN / SLACK_WEBHOOK_URL / LOKI_HOST channels.`,
            envHints: ['SENTRY_DSN', 'SLACK_WEBHOOK_URL', 'LOKI_HOST'],
          }
        : {
            key: 'observability',
            label: 'Error Tracking & Alerting',
            status: 'MISSING',
            provider: 'Local Winston + DB Only',
            detail: 'No external SENTRY_DSN, SLACK_WEBHOOK_URL, or LOKI_HOST configured for incident alerts.',
            envHints: ['SENTRY_DSN', 'SLACK_WEBHOOK_URL', 'LOKI_HOST'],
          };

  const hasVaultKey = Boolean(env.VAULT_MASTER_KEY && env.VAULT_MASTER_KEY.trim().length >= 32);
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() || '';
  const isDummyTurnstile = turnstileSecret.startsWith('1x00000000000000000000');
  const hasRealTurnstile = Boolean(turnstileSecret && !isDummyTurnstile);
  const hasAllowedOrigins = Boolean(env.ALLOWED_ORIGINS?.trim());

  const securityIssues: string[] = [];
  if (!hasVaultKey) securityIssues.push('VAULT_MASTER_KEY missing');
  if (isProd && !hasRealTurnstile) securityIssues.push('Production TURNSTILE_SECRET_KEY using test/missing key');
  if (isProd && !hasAllowedOrigins) securityIssues.push('ALLOWED_ORIGINS missing');

  const securityCheck: InfrastructureCheckItem =
    securityIssues.length === 0 && (hasRealTurnstile || !isProd)
      ? {
          key: 'security',
          label: 'Vault, CORS & Anti-Bot Guard',
          status: isDummyTurnstile ? 'DEGRADED' : 'READY',
          provider: isDummyTurnstile ? 'Vault OK + Test Turnstile (Non-Prod)' : 'AES-256 Vault + Prod Turnstile + CORS',
          detail: isDummyTurnstile
            ? 'Vault encryption active; Cloudflare test key active in non-production environment.'
            : 'Vault key, CORS allowlist, and Turnstile verification enforced.',
          envHints: ['VAULT_MASTER_KEY', 'TURNSTILE_SECRET_KEY', 'ALLOWED_ORIGINS'],
        }
      : {
          key: 'security',
          label: 'Vault, CORS & Anti-Bot Guard',
          status: hasVaultKey ? 'DEGRADED' : 'MISSING',
          provider: 'Action Required',
          detail: securityIssues.join('; ') || 'Check security configuration.',
          envHints: ['VAULT_MASTER_KEY', 'TURNSTILE_SECRET_KEY', 'ALLOWED_ORIGINS'],
        };

  const wildcardEnabled = env.WILDCARD_TLS_ENABLED === 'true';
  const wildcardDomain = env.WILDCARD_DOMAIN?.trim() || '*.xonitspace.com';
  const wildcardTlsCheck: InfrastructureCheckItem = wildcardEnabled
    ? {
        key: 'wildcardTls',
        label: 'Wildcard Tenant TLS',
        status: 'READY',
        provider: `Wildcard Cert (${wildcardDomain})`,
        detail: `Multi-tenant subdomain TLS active for ${wildcardDomain}.`,
        envHints: ['WILDCARD_DOMAIN', 'WILDCARD_TLS_ENABLED'],
      }
    : {
        key: 'wildcardTls',
        label: 'Wildcard Tenant TLS',
        status: 'DEGRADED',
        provider: 'Fixed Host SSL Only',
        detail: `Wildcard TLS for ${wildcardDomain} not enabled yet; run scripts/setup-wildcard-tls.sh with DNS-01 verification.`,
        envHints: ['WILDCARD_DOMAIN', 'WILDCARD_TLS_ENABLED'],
      };

  const checks = [
    emailCheck,
    objectStorageCheck,
    offsiteBackupsCheck,
    observabilityCheck,
    securityCheck,
    wildcardTlsCheck,
  ];

  const summary = {
    ready: checks.filter((c) => c.status === 'READY').length,
    degraded: checks.filter((c) => c.status === 'DEGRADED').length,
    missing: checks.filter((c) => c.status === 'MISSING').length,
  };

  return {
    overallStatus: summary.degraded === 0 && summary.missing === 0 ? 'PRODUCTION_READY' : 'ACTION_REQUIRED',
    checks,
    summary,
  };
}

/**
 * Dispatches 5xx/fatal application exceptions to configured Sentry DSN (HTTP Envelope API)
 * and rate-limited Slack webhook alerts without throwing or stalling request handling.
 */
export async function reportErrorToObservability(
  err: Error | any,
  context: ErrorReportContext = {},
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const statusCode = context.statusCode ?? err?.statusCode ?? 500;
  const shouldAlert = Boolean(context.fatal || statusCode >= 500);
  if (!shouldAlert) return;

  const message = err?.message ? String(err.message) : 'Unexpected server error';
  const stack = err?.stack ? String(err.stack) : undefined;
  const tasks: Promise<void>[] = [];

  const parsedDsn = parseSentryDsn(env.SENTRY_DSN);
  if (parsedDsn) {
    const eventId = crypto.randomBytes(16).toString('hex');
    const sentAt = new Date().toISOString();
    const envHeader = JSON.stringify({ event_id: eventId, sent_at: sentAt, dsn: parsedDsn.dsn });
    const itemHeader = JSON.stringify({ type: 'event' });
    const eventBody = JSON.stringify({
      event_id: eventId,
      timestamp: sentAt,
      level: context.fatal ? 'fatal' : 'error',
      platform: 'node',
      environment: env.NODE_ENV || 'development',
      server_name: env.HOSTNAME || 'xonit-backend',
      exception: {
        values: [
          {
            type: err?.name || 'Error',
            value: message,
            ...(stack ? { stacktrace: { frames: [{ filename: stack.split('\n')[1]?.trim() || 'unknown' }] } } : {}),
          },
        ],
      },
      tags: {
        errorCode: context.errorCode || 'INTERNAL_ERROR',
        statusCode: String(statusCode),
        tenantId: context.tenantId || 'platform',
      },
      request: context.path
        ? {
            method: context.method || 'UNKNOWN',
            url: context.path,
          }
        : undefined,
      user: context.userId ? { id: context.userId } : undefined,
    });

    const envelope = `${envHeader}\n${itemHeader}\n${eventBody}`;
    tasks.push(
      fetch(parsedDsn.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=xonit-node/1.0, sentry_key=${parsedDsn.publicKey}`,
        },
        body: envelope,
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined,
      })
        .then((res) => {
          if (!res.ok) {
            logger.warn(`[Observability] Sentry envelope returned HTTP ${res.status}`);
          }
        })
        .catch((dispatchErr: any) => {
          logger.warn(`[Observability] Failed sending error to Sentry: ${dispatchErr?.message}`);
        })
    );
  }

  const slackUrl = env.SLACK_WEBHOOK_URL?.trim();
  if (slackUrl) {
    const fingerprint = `${statusCode}:${context.path || 'process'}:${message.slice(0, 80)}`;
    const now = Date.now();
    const lastSent = recentSlackFingerprints.get(fingerprint) || 0;
    if (now - lastSent >= SLACK_COOLDOWN_MS) {
      recentSlackFingerprints.set(fingerprint, now);
      if (recentSlackFingerprints.size > 200) {
        const oldestKey = recentSlackFingerprints.keys().next().value;
        if (oldestKey) recentSlackFingerprints.delete(oldestKey);
      }

      const payload = {
        text: `🚨 *XONIT Backend ${context.fatal ? 'Fatal Process Exception' : `HTTP ${statusCode} Error`}*\n• *Env:* \`${env.NODE_ENV || 'development'}\`\n• *Route:* \`${context.method || 'PROCESS'} ${context.path || 'N/A'}\`\n• *Tenant:* \`${context.tenantId || 'platform'}\`\n• *Message:* ${message.slice(0, 300)}`,
      };

      tasks.push(
        fetch(slackUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined,
        })
          .then(() => undefined)
          .catch((slackErr: any) => {
            logger.warn(`[Observability] Failed sending error to Slack webhook: ${slackErr?.message}`);
          })
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export function __resetObservabilityCooldownsForTest(): void {
  recentSlackFingerprints.clear();
}
