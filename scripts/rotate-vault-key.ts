import dotenv from 'dotenv';
import prisma from '../src/config/prisma';
import {
  decryptVaultSecretWithKey,
  encryptVaultSecretWithKey,
  getVaultMasterKey,
} from '../src/utils/vault-crypto';

dotenv.config();

const LEGACY_DEFAULT_KEY = 'xonit-master-entropy-key-32-bytes-secure';

async function main() {
  const newKey = getVaultMasterKey();
  const useLegacy = process.argv.includes('--from-legacy');
  const dryRun = process.argv.includes('--dry-run');
  const oldKeys = [
    ...(process.env.VAULT_PREVIOUS_KEYS ? process.env.VAULT_PREVIOUS_KEYS.split(',').map((s) => s.trim()).filter(Boolean) : []),
    ...(useLegacy ? [LEGACY_DEFAULT_KEY] : []),
  ];

  if (oldKeys.length === 0) {
    throw new Error('Provide VAULT_PREVIOUS_KEYS in env or pass --from-legacy to rotate existing rows.');
  }

  const rows = await prisma.tenantIntegrationCredential.findMany();
  console.log(`Found ${rows.length} TenantIntegrationCredential record(s). Dry-run: ${dryRun}`);

  let rotated = 0;
  let alreadyCurrent = 0;
  let failed = 0;

  for (const row of rows) {
    const payload = {
      ciphertext: row.encryptedData,
      iv: row.iv,
      authTag: row.authTag,
    };

    try {
      decryptVaultSecretWithKey(payload, row.tenantId, newKey);
      alreadyCurrent++;
      continue;
    } catch {
      // Needs rotation from an older key
    }

    let plaintext: string | null = null;
    for (const candidate of oldKeys) {
      try {
        plaintext = decryptVaultSecretWithKey(payload, row.tenantId, candidate);
        break;
      } catch {
        // try next key
      }
    }

    if (plaintext === null) {
      console.error(`❌ Could not decrypt row ${row.id} (tenant=${row.tenantId}, provider=${row.provider})`);
      failed++;
      continue;
    }

    if (!dryRun) {
      const updatedPayload = encryptVaultSecretWithKey(plaintext, row.tenantId, newKey);
      await prisma.tenantIntegrationCredential.update({
        where: { id: row.id },
        data: {
          encryptedData: updatedPayload.ciphertext,
          iv: updatedPayload.iv,
          authTag: updatedPayload.authTag,
        },
      });
    }
    rotated++;
  }

  console.log(`Done: rotated=${rotated}, alreadyCurrent=${alreadyCurrent}, failed=${failed}`);
  await prisma.$disconnect();
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
