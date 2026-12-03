import { execFile, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import util from "util";
import { logger } from "../utils/logger";
import { sanitizePostgresUrlForCli } from "../utils/pg-url.util";

const execFilePromise = util.promisify(execFile);

/**
 * Runs GPG symmetric encryption using a pipe for the passphrase.
 * This avoids exposing the passphrase in the process list.
 */
function gpgEncrypt(passphrase: string, inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const gpg = spawn('gpg', [
      '--batch',
      '--yes',
      '--passphrase-fd', '0',
      '--symmetric',
      '--cipher-algo', 'AES256',
      '--output', outputPath,
      inputPath,
    ]);

    gpg.stdin.write(passphrase);
    gpg.stdin.end();

    let stderr = '';
    gpg.stderr.on('data', (data) => { stderr += data.toString(); });

    gpg.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`GPG exited with code ${code}: ${stderr}`));
      }
    });
  });
}

async function sendSlackAlert(message: string) {
  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message }),
    });
  } catch { /* non-critical */ }
}

export const dbBackupService = {
  async runEncryptedBackup(): Promise<void> {
    logger.info("[DBBackup] Starting encrypted database backup...");

    const dbUrlRaw = process.env.DATABASE_URL;
    const gpgKey = process.env.BACKUP_ENCRYPTION_KEY;
    const s3Uri = process.env.BACKUP_S3_URI || (process.env.AWS_S3_BUCKET_NAME ? `s3://${process.env.AWS_S3_BUCKET_NAME}/db-backups` : '');

    if (!dbUrlRaw || !gpgKey) {
      const msg = "[DBBackup] Missing required environment variables: DATABASE_URL and/or BACKUP_ENCRYPTION_KEY";
      logger.error(msg);
      await sendSlackAlert(`🔴 *DB Backup FAILED* — ${msg}`);
      return;
    }

    const cleanDbUrl = sanitizePostgresUrlForCli(dbUrlRaw);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `db-backup-${timestamp}.sql`;
    const encryptedFileName = `${backupFileName}.gpg`;
    const backupFilePath = path.join("/tmp", backupFileName);
    const encryptedFilePath = path.join("/tmp", encryptedFileName);

    try {
      logger.info(`[DBBackup] Running pg_dump to ${backupFilePath}`);
      await execFilePromise(
        'pg_dump',
        [cleanDbUrl, '--clean', '--if-exists', '--no-owner', '--no-privileges', '-f', backupFilePath],
        { maxBuffer: 50 * 1024 * 1024 }
      );

      const stats = fs.statSync(backupFilePath);
      if (stats.size < 512) {
        throw new Error(`pg_dump produced an unexpectedly tiny file (${stats.size} bytes) — aborting backup.`);
      }
      logger.info(`[DBBackup] pg_dump complete: ${stats.size} bytes`);

      logger.info(`[DBBackup] Encrypting backup with AES-256 GPG...`);
      await gpgEncrypt(gpgKey, backupFilePath, encryptedFilePath);

      const backupDir = fs.existsSync('/var/backups/xonit')
        ? '/var/backups/xonit'
        : path.resolve(process.cwd(), process.env.STORAGE_PATH || 'uploads', 'backups');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }

      const destPath = path.join(backupDir, encryptedFileName);
      fs.copyFileSync(encryptedFilePath, destPath);
      const sha = crypto.createHash('sha256').update(fs.readFileSync(destPath)).digest('hex');
      fs.writeFileSync(`${destPath}.sha256`, `${sha}\n`);

      let remoteStatus = 'local-only (set BACKUP_S3_URI for off-site sync)';
      if (s3Uri) {
        try {
          await execFilePromise('aws', ['s3', 'cp', destPath, `${s3Uri.replace(/\/+$/, '')}/${encryptedFileName}`, '--only-show-errors']);
          remoteStatus = `replicated to ${s3Uri}`;
        } catch (s3Err: any) {
          logger.warn(`[DBBackup] Off-site upload skipped/failed: ${s3Err?.message}`);
        }
      }

      const successMsg = `✅ *DB Backup Success* — \`${encryptedFileName}\` (${stats.size}B raw, sha256=${sha.slice(0, 12)}, ${remoteStatus})`;
      logger.info(`[DBBackup] ${successMsg}`);
      await sendSlackAlert(successMsg);
    } catch (error: any) {
      const errMsg = `🔴 *DB Backup FAILED* — ${error?.message || 'Unknown error'} at ${new Date().toUTCString()}`;
      logger.error("[DBBackup] Backup process failed:", error);
      await sendSlackAlert(errMsg);
    } finally {
      try { if (fs.existsSync(backupFilePath)) fs.unlinkSync(backupFilePath); } catch { /* noop */ }
      try { if (fs.existsSync(encryptedFilePath)) fs.unlinkSync(encryptedFilePath); } catch { /* noop */ }
    }
  }
};
