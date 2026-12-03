import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { authenticateJWT, requirePermission, AuthRequest } from '../middlewares/auth.middleware';

const router = Router();

// Base uploads directory
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_MIME_TO_EXT: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'application/pdf': ['.pdf'],
  'text/csv': ['.csv'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'application/vnd.ms-excel': ['.xls'],
};

/**
 * Resolves a tenant-scoped, canonically contained directory inside UPLOADS_DIR.
 * Prevents path traversal (`..`, leading slashes) and cross-tenant file access.
 */
function resolveTenantUploadTarget(req: Request): {
  dirPath: string;
  relativeFolder: string;
} {
  const user = (req as AuthRequest).user;
  const rawTenant = (user?.tenantId || 'platform').replace(/[^a-zA-Z0-9_-]/g, '');
  const tenantSegment = rawTenant || 'platform';

  const rawFolder = (req.body?.folder || req.query?.folder || '').toString();
  const safeSegments = rawFolder
    .split('/')
    .map((seg: string) => seg.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter((seg: string) => Boolean(seg) && seg !== '.' && seg !== '..' && seg !== tenantSegment);

  const relativeParts = [tenantSegment, ...safeSegments];
  const resolved = path.resolve(UPLOADS_DIR, ...relativeParts);
  const rootPrefix = UPLOADS_DIR.endsWith(path.sep) ? UPLOADS_DIR : `${UPLOADS_DIR}${path.sep}`;

  if (resolved !== UPLOADS_DIR && !resolved.startsWith(rootPrefix)) {
    throw new Error('Invalid upload folder path.');
  }

  return {
    dirPath: resolved,
    relativeFolder: relativeParts.join('/'),
  };
}

// Multer Disk Storage Configuration
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    try {
      const { dirPath } = resolveTenantUploadTarget(req);
      fs.mkdirSync(dirPath, { recursive: true });
      cb(null, dirPath);
    } catch (err: any) {
      cb(err, UPLOADS_DIR);
    }
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const cleanName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '-').substring(0, 30) || 'file';
    const uniqueId = randomUUID().substring(0, 8);
    cb(null, `${Date.now()}-${uniqueId}-${cleanName}${ext}`);
  }
});

// Strict MIME + Extension allowlist (blocks SVG/HTML/JS stored XSS)
const fileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedExts = ALLOWED_MIME_TO_EXT[file.mimetype];
  const ext = path.extname(file.originalname).toLowerCase();

  if (allowedExts && allowedExts.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error(`File type ${file.mimetype} (${ext || 'unknown ext'}) is not supported. Allowed: JPEG, PNG, WebP, GIF, PDF, CSV, Excel.`));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 25 * 1024 * 1024 // 25 MB
  }
});

// All upload bucket operations require valid JWT authentication
router.use(authenticateJWT);

/**
 * POST /api/v1/upload (and /upload)
 * Accepts single file ('file' or 'image') or multiple files ('files')
 */
router.post(
  '/',
  requirePermission('media:upload'),
  upload.fields([
    { name: 'file', maxCount: 10 },
    { name: 'image', maxCount: 10 },
    { name: 'files', maxCount: 20 },
    { name: 'upload', maxCount: 10 }
  ]),
  (req: Request, res: Response): void => {
    try {
      const filesMap = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const uploadedFiles: Express.Multer.File[] = [];

      if (filesMap) {
        Object.values(filesMap).forEach(arr => {
          if (Array.isArray(arr)) {
            uploadedFiles.push(...arr);
          }
        });
      }

      if (uploadedFiles.length === 0) {
        res.status(400).json({ success: false, message: 'No file uploaded. Please specify file, image, or files field.' });
        return;
      }

      const { dirPath, relativeFolder } = resolveTenantUploadTarget(req);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }

      const results = uploadedFiles.map(f => {
        const expectedPath = path.join(dirPath, f.filename);
        if (f.path !== expectedPath && fs.existsSync(f.path)) {
          fs.renameSync(f.path, expectedPath);
        }

        const relativeUrl = `/uploads/${relativeFolder}/${f.filename}`;
        return {
          filename: f.filename,
          originalname: f.originalname,
          mimetype: f.mimetype,
          size: f.size,
          url: relativeUrl,
          path: relativeUrl
        };
      });

      if (results.length === 1 && results[0]) {
        const single = results[0];
        res.status(201).json({
          success: true,
          url: single.url,
          filename: single.filename,
          size: single.size,
          mimetype: single.mimetype,
          data: single
        });
        return;
      }

      res.status(201).json({
        success: true,
        count: results.length,
        files: results,
        data: results
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'File upload failed' });
    }
  }
);

/**
 * GET /api/v1/upload
 * Lists stored files scoped to the authenticated tenant's folder
 */
router.get('/', requirePermission('media:view_library'), (req: Request, res: Response) => {
  try {
    const { dirPath, relativeFolder } = resolveTenantUploadTarget(req);

    if (!fs.existsSync(dirPath)) {
      res.json({ success: true, total: 0, files: [] });
      return;
    }

    const items = fs.readdirSync(dirPath, { withFileTypes: true });
    const files = items
      .filter(item => item.isFile() && !item.name.startsWith('.'))
      .map(item => {
        const filePath = path.join(dirPath, item.name);
        const stats = fs.statSync(filePath);
        const relativeUrl = `/uploads/${relativeFolder}/${item.name}`;
        return {
          filename: item.name,
          url: relativeUrl,
          size: stats.size,
          modifiedAt: stats.mtime
        };
      });

    res.json({
      success: true,
      total: files.length,
      files
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * DELETE /api/v1/upload/:filename
 * Removes a file scoped to the authenticated tenant's folder
 */
router.delete('/:filename', requirePermission('media:delete'), (req: Request, res: Response): void => {
  try {
    const rawParam = req.params.filename;
    const paramFilename = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    if (!paramFilename) {
      res.status(400).json({ success: false, message: 'Filename parameter is required.' });
      return;
    }

    const filename = path.basename(paramFilename);
    const { dirPath } = resolveTenantUploadTarget(req);
    const targetFile = path.resolve(dirPath, filename);

    if (!targetFile.startsWith(dirPath + path.sep)) {
      res.status(400).json({ success: false, message: 'Invalid file path.' });
      return;
    }

    if (fs.existsSync(targetFile)) {
      fs.unlinkSync(targetFile);
      res.json({ success: true, message: `File ${filename} removed.` });
      return;
    }

    res.status(404).json({ success: false, message: 'File not found.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
