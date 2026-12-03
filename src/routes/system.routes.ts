import { Router } from "express";
import { SystemController } from "../controllers/system.controller";
import { authenticateJWT, requirePlatformAdmin } from "../middlewares/auth.middleware";

const router = Router();

// Public Health Check
router.get("/health", SystemController.getHealth);

// SuperAdmin VPS Diagnostics & Telemetry
router.get(
  "/telemetry",
  authenticateJWT,
  requirePlatformAdmin,
  SystemController.getTelemetry
);

// SuperAdmin Recent Error Logs
router.get(
  "/errors",
  authenticateJWT,
  requirePlatformAdmin,
  SystemController.getErrorLogs
);

// SuperAdmin Manual Backup Trigger
router.post(
  "/backup",
  authenticateJWT,
  requirePlatformAdmin,
  SystemController.triggerBackup
);

export default router;
