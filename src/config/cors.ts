import { CorsOptions } from 'cors';

const PLATFORM_DOMAINS = ['xonitspace.com', 'xonit.space'];
const LOCAL_OR_PRIVATE_HOST_RE =
  /^(localhost|127\.0\.0\.1|.*\.localhost|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;

function getConfiguredOrigins(): Set<string> {
  const raw = [
    process.env.FRONTEND_URL,
    process.env.ADMIN_URL,
    process.env.STOREFRONT_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []),
  ]
    .map((s) => (s || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const set = new Set<string>();
  for (const item of raw) {
    set.add(item);
    if (item.startsWith('https://') && !item.startsWith('https://www.')) {
      set.add(item.replace('https://', 'https://www.'));
    } else if (item.startsWith('http://') && !item.startsWith('http://www.')) {
      set.add(item.replace('http://', 'http://www.'));
    }
  }
  return set;
}

/**
 * Evaluates whether a browser Origin is trusted for credentialed app/ERP/POS requests.
 */
export function isOriginAllowed(origin: string | undefined): boolean {
  // Non-browser clients (curl, server-to-server, mobile POS apps) omit Origin
  if (!origin) return true;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const normalizedOrigin = parsed.origin;
  const configured = getConfiguredOrigins();
  if (configured.has(normalizedOrigin)) {
    return true;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isProduction = process.env.NODE_ENV === 'production';

  // First-party platform & wildcard tenant subdomains
  const isPlatformSubdomain = PLATFORM_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
  if (isPlatformSubdomain) {
    // In production, require HTTPS on platform subdomains
    return !isProduction || parsed.protocol === 'https:';
  }

  // Localhost & private LAN POS origins allowed in non-production environments
  if (!isProduction && LOCAL_OR_PRIVATE_HOST_RE.test(hostname)) {
    return true;
  }

  return false;
}

export const APP_CORS_OPTIONS: CorsOptions = {
  origin: (origin, callback) => {
    callback(null, isOriginAllowed(origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-csrf-token',
    'x-client-id',
    'x-api-key',
    'x-tenant-id',
    'x-tenant-slug',
    'x-branch-id',
    'x-refresh-token',
  ],
  exposedHeaders: ['set-cookie', 'x-csrf-token'],
};

/**
 * Scoped CORS policy for public Headless API-key endpoints (never issues/accepts session cookies).
 */
export const HEADLESS_CORS_OPTIONS: CorsOptions = {
  origin: '*',
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'x-client-id', 'x-api-key', 'x-tenant-id', 'x-tenant-slug'],
};
