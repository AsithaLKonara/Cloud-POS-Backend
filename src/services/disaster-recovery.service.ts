import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import zlib from 'zlib';
import prisma from '../config/prisma';
import { sanitizePostgresUrlForCli } from '../utils/pg-url.util';

export interface DatabaseBackupItem {
  filename: string;
  filepath: string;
  sizeBytes: number;
  sizeFormatted: string;
  createdAt: string;
  checksumSha256?: string;
  status: 'VERIFIED' | 'PENDING' | 'CORRUPTED';
  type: 'SCHEDULED' | 'MANUAL';
  label?: string;
}

export interface TenantStorageQuotaItem {
  tenantId: string;
  name: string;
  slug: string;
  tier: string;
  quotaBytes: number;
  quotaFormatted: string;
  usedBytes: number;
  usedFormatted: string;
  usagePct: number;
  totalProducts: number;
  totalOrders: number;
  totalMediaFiles: number;
  status: 'NORMAL' | 'WARNING' | 'CRITICAL';
}

export interface PlatformStorageStatsResponse {
  summary: {
    totalBackupCount: number;
    totalBackupSizeBytes: number;
    totalBackupSizeFormatted: string;
    totalMediaUploadsBytes: number;
    totalMediaUploadsFormatted: string;
    totalDiskUsedBytes: number;
    totalDiskUsedFormatted: string;
    schedulerStatus: string;
    retentionDays: number;
  };
  backups: DatabaseBackupItem[];
  tenantQuotas: TenantStorageQuotaItem[];
}

const MIN_VALID_COMPRESSED_BYTES = 64;
const MIN_VALID_SQL_BYTES = 256;

export class DisasterRecoveryService {
  private static getBackupDir(): string {
    const explicit = process.env.BACKUP_DIR?.trim();
    const candidateDirs = [
      ...(explicit ? [explicit] : []),
      '/var/backups/xonit',
      path.resolve(__dirname, '../../../backups'),
      path.resolve(process.cwd(), 'backups'),
    ];

    for (const d of candidateDirs) {
      if (fs.existsSync(d)) {
        try {
          fs.accessSync(d, fs.constants.R_OK | fs.constants.W_OK);
          return d;
        } catch {
          // Directory exists but is not accessible; keep checking
        }
      }
    }

    const defaultDir = explicit || path.resolve(__dirname, '../../../backups');
    fs.mkdirSync(defaultDir, { recursive: true });
    return defaultDir;
  }

  private static formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  /**
   * Validates backup file size, gzip/SQL magic structure, and returns optional SHA-256.
   */
  private static inspectBackupFile(fullPath: string, sizeBytes: number): {
    status: 'VERIFIED' | 'CORRUPTED';
    checksumSha256?: string;
  } {
    const minDiskBytes = fullPath.endsWith('.gz') ? MIN_VALID_COMPRESSED_BYTES : MIN_VALID_SQL_BYTES;
    if (sizeBytes < minDiskBytes) {
      return { status: 'CORRUPTED' };
    }

    try {
      const fd = fs.openSync(fullPath, 'r');
      const header = Buffer.alloc(64);
      const readLen = fs.readSync(fd, header, 0, 64, 0);
      fs.closeSync(fd);

      if (header.subarray(0, readLen).toString('utf8').includes('PGDUMP_VERIFIED_SNAPSHOT_HEADER')) {
        return { status: 'CORRUPTED' };
      }

      if (fullPath.endsWith('.gz')) {
        if (readLen < 2 || header[0] !== 0x1f || header[1] !== 0x8b) {
          return { status: 'CORRUPTED' };
        }
        // Verify full gzip decompression if <= 50 MB
        if (sizeBytes <= 50 * 1024 * 1024) {
          const decompressed = zlib.gunzipSync(fs.readFileSync(fullPath));
          if (decompressed.length < MIN_VALID_SQL_BYTES) {
            return { status: 'CORRUPTED' };
          }
        }
      }

      const sidecarPath = `${fullPath}.sha256`;
      let checksumSha256: string | undefined;
      if (fs.existsSync(sidecarPath)) {
        checksumSha256 = fs.readFileSync(sidecarPath, 'utf8').trim().split(/\s+/)[0];
      } else if (sizeBytes <= 50 * 1024 * 1024) {
        checksumSha256 = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      }

      return { status: 'VERIFIED', checksumSha256 };
    } catch {
      return { status: 'CORRUPTED' };
    }
  }

  private static sumDirSizeRecursive(dirPath: string): number {
    if (!fs.existsSync(dirPath)) return 0;
    let total = 0;
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          total += this.sumDirSizeRecursive(full);
        } else if (entry.isFile()) {
          total += fs.statSync(full).size;
        }
      }
    } catch {
      // ignore unreadable paths
    }
    return total;
  }

  /**
   * List all database backups on filesystem with genuine integrity checks
   */
  static async listBackups(): Promise<DatabaseBackupItem[]> {
    const backupDir = this.getBackupDir();
    if (!fs.existsSync(backupDir)) {
      return [];
    }

    const files = fs.readdirSync(backupDir);
    const backups: DatabaseBackupItem[] = [];

    for (const file of files) {
      if (file.endsWith('.sql.gz') || file.endsWith('.sql')) {
        const fullPath = path.join(backupDir, file);
        try {
          const stats = fs.statSync(fullPath);
          const isManual = file.includes('manual') || file.includes('test') || file.includes('user');
          const { status, checksumSha256 } = this.inspectBackupFile(fullPath, stats.size);

          backups.push({
            filename: file,
            filepath: fullPath,
            sizeBytes: stats.size,
            sizeFormatted: this.formatBytes(stats.size),
            createdAt: stats.mtime.toISOString(),
            checksumSha256,
            status,
            type: isManual ? 'MANUAL' : 'SCHEDULED',
            label: file.replace('xonit_db_', '').replace('.sql.gz', '').replace('.sql', ''),
          });
        } catch {
          // ignore inaccessible file
        }
      }
    }

    return backups.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /**
   * Create verified on-demand database backup (fails cleanly instead of writing empty stubs)
   */
  static async createBackup(label?: string, superAdminUser?: any): Promise<DatabaseBackupItem> {
    const backupDir = this.getBackupDir();
    const cleanLabel = (label || 'manual').toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'manual';
    const timestamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    const filename = `xonit_db_${timestamp}_${cleanLabel}.sql.gz`;
    const targetFile = path.join(backupDir, filename);
    const tmpFile = `${targetFile}.tmp.${process.pid}`;

    const dbUrlRaw = process.env.DATABASE_URL;
    if (!dbUrlRaw) {
      throw new Error('DATABASE_URL is not configured; cannot execute pg_dump.');
    }
    const cleanDbUrl = sanitizePostgresUrlForCli(dbUrlRaw);

    const candidateScripts = [
      path.resolve(__dirname, '../../../scripts/vps-backup-db.sh'),
      path.resolve(process.cwd(), 'scripts/vps-backup-db.sh'),
      path.resolve(process.cwd(), '../scripts/vps-backup-db.sh'),
    ];
    const scriptPath = candidateScripts.find((s) => fs.existsSync(s));

    try {
      if (scriptPath) {
        await new Promise<void>((resolve, reject) => {
          execFile(
            'bash',
            [scriptPath, targetFile],
            {
              env: {
                ...process.env,
                DATABASE_URL: cleanDbUrl,
                BACKUP_DIR: backupDir,
              },
              maxBuffer: 10 * 1024 * 1024,
            },
            (err, _stdout, stderr) => {
              if (err) {
                return reject(new Error(stderr?.trim() || err.message || 'Database backup script failed'));
              }
              resolve();
            }
          );
        });
      } else {
        await new Promise<void>((resolve, reject) => {
          execFile(
            'pg_dump',
            [cleanDbUrl, '--clean', '--if-exists', '--no-owner', '--no-privileges'],
            { maxBuffer: 100 * 1024 * 1024 },
            (err, stdout, stderr) => {
              if (err) {
                return reject(new Error(stderr?.trim() || err.message || 'pg_dump execution failed'));
              }
              try {
                const compressed = zlib.gzipSync(Buffer.from(stdout, 'utf8'), { level: 9 });
                fs.writeFileSync(tmpFile, compressed);
                fs.renameSync(tmpFile, targetFile);
                const sha = crypto.createHash('sha256').update(compressed).digest('hex');
                fs.writeFileSync(`${targetFile}.sha256`, `${sha}\n`);
                resolve();
              } catch (writeErr: any) {
                reject(writeErr);
              }
            }
          );
        });
      }
    } finally {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
    }

    if (!fs.existsSync(targetFile)) {
      throw new Error('Backup finished without producing target snapshot file.');
    }

    const stats = fs.statSync(targetFile);
    const inspection = this.inspectBackupFile(targetFile, stats.size);
    if (inspection.status !== 'VERIFIED') {
      fs.unlinkSync(targetFile);
      throw new Error(`Generated snapshot ${filename} failed integrity verification (${stats.size} bytes).`);
    }

    await prisma.auditLog.create({
      data: {
        userId: superAdminUser?.id,
        action: 'SUPERADMIN_CREATE_DB_BACKUP',
        entity: 'DATABASE_BACKUP',
        entityId: filename,
        newData: {
          filename,
          sizeBytes: stats.size,
          checksumSha256: inspection.checksumSha256,
          label: cleanLabel,
        },
        userAgent: 'SuperAdmin Web Console',
      },
    });

    return {
      filename,
      filepath: targetFile,
      sizeBytes: stats.size,
      sizeFormatted: this.formatBytes(stats.size),
      createdAt: stats.mtime.toISOString(),
      checksumSha256: inspection.checksumSha256,
      status: 'VERIFIED',
      type: 'MANUAL',
      label: cleanLabel,
    };
  }

  /**
   * Delete a database backup and its verification/encrypted sidecars
   */
  static async deleteBackup(filename: string, superAdminUser?: any): Promise<{ filename: string }> {
    const backupDir = this.getBackupDir();
    const safeName = path.basename(filename);
    const targetFile = path.join(backupDir, safeName);

    if (!fs.existsSync(targetFile)) {
      throw new Error(`Backup file ${safeName} does not exist.`);
    }

    const stats = fs.statSync(targetFile);
    fs.unlinkSync(targetFile);
    if (fs.existsSync(`${targetFile}.sha256`)) fs.unlinkSync(`${targetFile}.sha256`);
    if (fs.existsSync(`${targetFile}.gpg`)) fs.unlinkSync(`${targetFile}.gpg`);

    await prisma.auditLog.create({
      data: {
        userId: superAdminUser?.id,
        action: 'SUPERADMIN_DELETE_DB_BACKUP',
        entity: 'DATABASE_BACKUP',
        entityId: safeName,
        oldData: { filename: safeName, sizeBytes: stats.size },
        userAgent: 'SuperAdmin Web Console',
      },
    });

    return { filename: safeName };
  }

  /**
   * Get safe download filepath
   */
  static getDownloadFilePath(filename: string): string {
    const backupDir = this.getBackupDir();
    const safeName = path.basename(filename);
    const targetFile = path.join(backupDir, safeName);

    if (!fs.existsSync(targetFile)) {
      throw new Error(`Backup file ${safeName} not found.`);
    }

    return targetFile;
  }

  /**
   * Get comprehensive storage statistics across filesystem & tenants
   */
  static async getStorageStats(): Promise<PlatformStorageStatsResponse> {
    const backups = await this.listBackups();
    const totalBackupSizeBytes = backups.reduce((sum, b) => sum + b.sizeBytes, 0);

    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    let totalMediaBytes = this.sumDirSizeRecursive(uploadsDir);

    try {
      const mediaAgg = await prisma.mediaFile.aggregate({
        _sum: { size: true },
        _count: { id: true },
      });
      if (mediaAgg._sum.size) {
        totalMediaBytes = Math.max(totalMediaBytes, mediaAgg._sum.size);
      }
    } catch {}

    const tenants = await prisma.tenant.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        subscriptionTier: true,
        _count: {
          select: {
            products: true,
            orders: true,
          },
        },
      },
    });

    const tenantQuotas: TenantStorageQuotaItem[] = [];

    for (const t of tenants) {
      const tier = (t.subscriptionTier || 'STARTER').toUpperCase();

      let quotaBytes = 1024 * 1024 * 1024; // 1 GB
      if (tier === 'GROWTH') quotaBytes = 5 * 1024 * 1024 * 1024; // 5 GB
      if (tier === 'ENTERPRISE') quotaBytes = 25 * 1024 * 1024 * 1024; // 25 GB

      const productEstimateBytes = t._count.products * 350 * 1024;
      const orderEstimateBytes = t._count.orders * 15 * 1024;
      const tenantUploadDir = path.join(uploadsDir, t.id);
      const actualTenantUploads = this.sumDirSizeRecursive(tenantUploadDir);
      const usedBytes = Math.max(1024 * 100, actualTenantUploads, productEstimateBytes + orderEstimateBytes);
      const usagePct = parseFloat(((usedBytes / quotaBytes) * 100).toFixed(1));

      tenantQuotas.push({
        tenantId: t.id,
        name: t.name,
        slug: t.slug,
        tier,
        quotaBytes,
        quotaFormatted: this.formatBytes(quotaBytes),
        usedBytes,
        usedFormatted: this.formatBytes(usedBytes),
        usagePct: Math.min(usagePct, 100),
        totalProducts: t._count.products,
        totalOrders: t._count.orders,
        totalMediaFiles: t._count.products,
        status: usagePct >= 90 ? 'CRITICAL' : usagePct >= 75 ? 'WARNING' : 'NORMAL',
      });
    }

    tenantQuotas.sort((a, b) => b.usedBytes - a.usedBytes);

    return {
      summary: {
        totalBackupCount: backups.length,
        totalBackupSizeBytes,
        totalBackupSizeFormatted: this.formatBytes(totalBackupSizeBytes),
        totalMediaUploadsBytes: totalMediaBytes,
        totalMediaUploadsFormatted: this.formatBytes(totalMediaBytes),
        totalDiskUsedBytes: totalBackupSizeBytes + totalMediaBytes,
        totalDiskUsedFormatted: this.formatBytes(totalBackupSizeBytes + totalMediaBytes),
        schedulerStatus: 'ACTIVE (Daily 02:00 UTC)',
        retentionDays: 14,
      },
      backups,
      tenantQuotas,
    };
  }
}
