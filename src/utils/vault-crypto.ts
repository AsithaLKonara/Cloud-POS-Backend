import crypto from 'crypto';

/**
 * Vault Encryption Utilities
 * Uses AES-256-GCM with Envelope Key Derivation (HKDF) per tenant.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits recommended for GCM
const AUTH_TAG_LENGTH = 16; // 128 bits
const MASTER_KEY_INFO = 'xonit-vault-tenant-v1';
const MIN_MASTER_KEY_LENGTH = 32;

const DISALLOWED_MASTER_KEYS = new Set([
  'xonit-master-entropy-key-32-bytes-secure',
  'your_vault_master_key_here',
  'change_this_to_a_secure_random_64_char_hex_key',
  'changeme',
]);

// Ephemeral per-process fallback key strictly for isolated unit tests when env is unset
let ephemeralTestKey: string | null = null;

function isWeakMasterKey(key: string): boolean {
  return key.length < MIN_MASTER_KEY_LENGTH || DISALLOWED_MASTER_KEYS.has(key);
}

/**
 * Resolves and validates the primary master encryption key.
 * Refuses missing, short (<32 chars), or hardcoded placeholder keys outside isolated test runs.
 */
export function getVaultMasterKey(): string {
  const configured = process.env.VAULT_MASTER_KEY?.trim();

  if (configured) {
    if (isWeakMasterKey(configured)) {
      throw new Error(
        `VAULT_MASTER_KEY is too weak or uses a prohibited placeholder (minimum ${MIN_MASTER_KEY_LENGTH} characters required).`
      );
    }
    return configured;
  }

  if (process.env.NODE_ENV === 'test') {
    if (!ephemeralTestKey) {
      ephemeralTestKey = crypto.randomBytes(32).toString('hex');
    }
    return ephemeralTestKey;
  }

  throw new Error(
    'VAULT_MASTER_KEY is missing. Refusing to fall back to a hardcoded encryption key. Generate one with: openssl rand -hex 32'
  );
}

/**
 * Validates vault master key configuration at application startup.
 */
export function assertVaultConfig(): void {
  getVaultMasterKey();
}

/**
 * Derives a tenant-specific 256-bit encryption key using HKDF-SHA256.
 */
function deriveTenantKey(tenantId: string, masterKey: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      masterKey,
      tenantId, // Salt with tenantId for absolute tenant key isolation
      MASTER_KEY_INFO,
      32 // 256 bits
    )
  );
}

export interface EncryptedPayload {
  ciphertext: string; // Base64
  iv: string;         // Base64
  authTag: string;    // Base64
}

export function encryptVaultSecretWithKey(
  plaintext: string,
  tenantId: string,
  masterKey: string
): EncryptedPayload {
  if (!tenantId) {
    throw new Error('Tenant ID is strictly required for vault encryption isolation.');
  }
  if (!masterKey || masterKey.length < MIN_MASTER_KEY_LENGTH) {
    throw new Error(`Master key must be at least ${MIN_MASTER_KEY_LENGTH} characters.`);
  }

  const key = deriveTenantKey(tenantId, masterKey);
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  let encrypted = cipher.update(plaintext, 'utf8', 'base64');
  encrypted += cipher.final('base64');

  const authTag = cipher.getAuthTag().toString('base64');

  return {
    ciphertext: encrypted,
    iv: iv.toString('base64'),
    authTag,
  };
}

export function decryptVaultSecretWithKey(
  payload: EncryptedPayload,
  tenantId: string,
  masterKey: string
): string {
  if (!tenantId) {
    throw new Error('Tenant ID is strictly required for vault decryption isolation.');
  }

  const key = deriveTenantKey(tenantId, masterKey);
  const iv = Buffer.from(payload.iv, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(payload.ciphertext, 'base64', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}

/**
 * Encrypts a plaintext string or serialized JSON object for a specific tenant.
 */
export function encryptVaultSecret(plaintext: string, tenantId: string): EncryptedPayload {
  return encryptVaultSecretWithKey(plaintext, tenantId, getVaultMasterKey());
}

/**
 * Decrypts a ciphertext payload for a specific tenant using AES-256-GCM.
 * Supports optional rotation read-fallback via VAULT_PREVIOUS_KEYS (comma-separated).
 */
export function decryptVaultSecret(payload: EncryptedPayload, tenantId: string): string {
  const primaryKey = getVaultMasterKey();
  try {
    return decryptVaultSecretWithKey(payload, tenantId, primaryKey);
  } catch (primaryErr) {
    const prevRaw = process.env.VAULT_PREVIOUS_KEYS?.trim();
    if (prevRaw) {
      const candidates = prevRaw
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      for (const candidateKey of candidates) {
        try {
          return decryptVaultSecretWithKey(payload, tenantId, candidateKey);
        } catch {
          // Try next previous key
        }
      }
    }
    throw primaryErr;
  }
}

/**
 * Rotates an encrypted payload from an old master key to the active (or specified) master key.
 */
export function rotateVaultPayload(
  payload: EncryptedPayload,
  tenantId: string,
  oldMasterKey: string,
  newMasterKey: string = getVaultMasterKey()
): EncryptedPayload {
  const plaintext = decryptVaultSecretWithKey(payload, tenantId, oldMasterKey);
  return encryptVaultSecretWithKey(plaintext, tenantId, newMasterKey);
}

/**
 * Encrypts a JavaScript object (e.g. gateway credentials) into base64 strings.
 */
export function encryptVaultJson<T = any>(data: T, tenantId: string): EncryptedPayload {
  return encryptVaultSecret(JSON.stringify(data), tenantId);
}

/**
 * Decrypts a ciphertext payload back into a parsed JavaScript object.
 */
export function decryptVaultJson<T = any>(payload: EncryptedPayload, tenantId: string): T {
  const jsonString = decryptVaultSecret(payload, tenantId);
  return JSON.parse(jsonString);
}

/**
 * Masks a sensitive secret key for UI display (e.g., ••••••••a1b2).
 */
export function maskSecretValue(secret?: string | null): string {
  if (!secret) return '';
  if (secret.length <= 4) return '••••';
  return `••••••••${secret.slice(-4)}`;
}
