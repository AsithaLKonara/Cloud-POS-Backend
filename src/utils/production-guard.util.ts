import { AppError } from '../middlewares/errorHandler';

/**
 * Allows mock/sandbox integration fallbacks only in non-production environments
 * or when ALLOW_MOCK_INTEGRATIONS === 'true' is explicitly enabled for staging.
 */
export function isMockFallbackAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== 'production') {
    return true;
  }
  return env.ALLOW_MOCK_INTEGRATIONS === 'true';
}

/**
 * Throws a 503 AppError in production when required live integration credentials are
 * missing instead of silently returning simulated/mocked success payloads.
 */
export function assertProductionIntegration(
  integrationName: string,
  isConfigured: boolean,
  missingHint: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (isConfigured || isMockFallbackAllowed(env)) {
    return;
  }
  throw new AppError(
    `[${integrationName}] Live credentials are not configured for production (${missingHint}). Mock fallback is disabled.`,
    503,
    true,
    'INTEGRATION_UNCONFIGURED'
  );
}
