import {
  assertVaultConfig,
  decryptVaultJson,
  decryptVaultSecret,
  decryptVaultSecretWithKey,
  encryptVaultJson,
  encryptVaultSecret,
  encryptVaultSecretWithKey,
  getVaultMasterKey,
  rotateVaultPayload,
} from '../utils/vault-crypto';

describe('P0.3 Vault Encryption & Key Management', () => {
  const ORIGINAL_ENV = { ...process.env };
  const STRONG_KEY_1 = 'a'.repeat(64);
  const STRONG_KEY_2 = 'b'.repeat(64);

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('throws outside isolated test mode when VAULT_MASTER_KEY is missing, weak, or uses the legacy hardcoded key', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.VAULT_MASTER_KEY;
    expect(() => getVaultMasterKey()).toThrow(/VAULT_MASTER_KEY is missing/);

    process.env.VAULT_MASTER_KEY = 'short-key';
    expect(() => assertVaultConfig()).toThrow(/minimum 32 characters/);

    process.env.VAULT_MASTER_KEY = 'xonit-master-entropy-key-32-bytes-secure';
    expect(() => assertVaultConfig()).toThrow(/prohibited placeholder/);
  });

  it('passes validation with a 32+ char key and isolates ciphertext by tenantId', () => {
    process.env.NODE_ENV = 'production';
    process.env.VAULT_MASTER_KEY = STRONG_KEY_1;
    expect(getVaultMasterKey()).toBe(STRONG_KEY_1);

    const encrypted = encryptVaultJson({ apiSecret: 'payhere-secret-999' }, 'tenant-a');
    expect(decryptVaultJson<{ apiSecret: string }>(encrypted, 'tenant-a').apiSecret).toBe('payhere-secret-999');

    // Cross-tenant decryption MUST fail AES-GCM auth tag verification
    expect(() => decryptVaultJson(encrypted, 'tenant-b')).toThrow();
  });

  it('rejects tampered ciphertext or authTag', () => {
    process.env.NODE_ENV = 'production';
    process.env.VAULT_MASTER_KEY = STRONG_KEY_1;

    const encrypted = encryptVaultSecret('top-secret-token', 'tenant-a');
    const tampered = {
      ...encrypted,
      ciphertext: Buffer.from('tampered-payload-bytes').toString('base64'),
    };
    expect(() => decryptVaultSecret(tampered, 'tenant-a')).toThrow();
  });

  it('rotates encrypted payloads cleanly from legacy/previous key to a new VAULT_MASTER_KEY', () => {
    const legacy = encryptVaultSecretWithKey(
      JSON.stringify({ merchantSecret: 'legacy-123' }),
      'tenant-a',
      'xonit-master-entropy-key-32-bytes-secure'
    );

    const rotated = rotateVaultPayload(
      legacy,
      'tenant-a',
      'xonit-master-entropy-key-32-bytes-secure',
      STRONG_KEY_2
    );

    // Legacy key can no longer decrypt rotated payload
    expect(() =>
      decryptVaultSecretWithKey(rotated, 'tenant-a', 'xonit-master-entropy-key-32-bytes-secure')
    ).toThrow();

    process.env.NODE_ENV = 'production';
    process.env.VAULT_MASTER_KEY = STRONG_KEY_2;
    expect(JSON.parse(decryptVaultSecret(rotated, 'tenant-a')).merchantSecret).toBe('legacy-123');
  });

  it('supports VAULT_PREVIOUS_KEYS read fallback during live rotation', () => {
    const encryptedOld = encryptVaultSecretWithKey('old-secret', 'tenant-a', STRONG_KEY_1);
    process.env.NODE_ENV = 'production';
    process.env.VAULT_MASTER_KEY = STRONG_KEY_2;
    delete process.env.VAULT_PREVIOUS_KEYS;

    expect(() => decryptVaultSecret(encryptedOld, 'tenant-a')).toThrow();

    process.env.VAULT_PREVIOUS_KEYS = STRONG_KEY_1;
    expect(decryptVaultSecret(encryptedOld, 'tenant-a')).toBe('old-secret');
  });
});
