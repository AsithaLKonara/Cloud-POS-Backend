import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Cloudflare official test secret (always returns success from siteverify when given a token)
export const TEST_ALWAYS_PASS_SECRET = '1x0000000000000000000000000000000AA';

/**
 * Validates Turnstile configuration during production startup.
 * Logs explicit warnings/errors if test secrets are active or secret is missing.
 */
export function assertTurnstileConfig(): void {
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_CAPTCHA === 'false') {
    return;
  }

  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret || secret === 'disabled') {
    logger.error('[Turnstile] CRITICAL: TURNSTILE_SECRET_KEY is not configured in production while ENABLE_CAPTCHA is enabled.');
    return;
  }

  if (secret === TEST_ALWAYS_PASS_SECRET) {
    logger.warn(
      '[Turnstile] SECURITY WARNING: Production is configured with Cloudflare always-pass test key (1x000000...). Set your live secret from dash.cloudflare.com.'
    );
  }
}

export const verifyTurnstile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Non-production or explicit opt-out
    if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_CAPTCHA === 'false') {
      return next();
    }

    const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
    if (!secret || secret === 'disabled') {
      return res.status(503).json({
        success: false,
        error: 'CAPTCHA verification is not configured on the server.',
      });
    }

    // Refuse Cloudflare test secret in production if strict live enforcement is enabled
    if (secret === TEST_ALWAYS_PASS_SECRET && process.env.TURNSTILE_REQUIRE_LIVE === 'true') {
      return res.status(503).json({
        success: false,
        error: 'Production requires a live Cloudflare Turnstile secret key.',
      });
    }

    const token = req.body?.turnstileToken;
    if (!token || typeof token !== 'string' || !token.trim()) {
      return res.status(403).json({
        success: false,
        error: 'CAPTCHA verification is required.',
      });
    }

    const formData = new URLSearchParams();
    formData.append('secret', secret);
    formData.append('response', token.trim());
    if (req.ip) formData.append('remoteip', req.ip);

    const response = await fetch(VERIFY_URL, {
      method: 'POST',
      body: formData,
    });

    const data: any = await response.json();

    if (data?.success) {
      return next();
    }

    logger.warn(`[Turnstile] Verification failed from IP ${req.ip}`, { codes: data?.['error-codes'] });
    return res.status(403).json({
      success: false,
      error: 'CAPTCHA verification failed. Please refresh and try again.',
    });
  } catch (error) {
    logger.error('[Turnstile] Error during verification:', error);
    if (process.env.TURNSTILE_FAIL_OPEN === 'true') {
      return next();
    }
    return res.status(503).json({
      success: false,
      error: 'CAPTCHA verification service unavailable. Please try again shortly.',
    });
  }
};
