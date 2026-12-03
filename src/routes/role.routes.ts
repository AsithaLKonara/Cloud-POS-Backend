import { Router } from "express";
import { RoleController } from "../controllers/role.controller";
import { authenticateJWT, requirePermission, requirePlatformAdmin } from "../middlewares/auth.middleware";
import { auditLog } from "../middlewares/audit.middleware";

const router = Router();

// Seed default roles and permissions (Platform SuperAdmin only)
router.post("/seed", authenticateJWT, requirePlatformAdmin, RoleController.seedRoles);

// Permissions catalog
router.get("/permissions", authenticateJWT, RoleController.getAllPermissions);

// Roles CRUD
router.get("/", authenticateJWT, requirePermission("system:manage_roles"), RoleController.getAllRoles);
router.get("/:id", authenticateJWT, requirePermission("system:manage_roles"), RoleController.getRoleById);
router.post("/", authenticateJWT, requirePermission("system:manage_roles"), auditLog('Role', 'CREATE'), RoleController.createRole);
router.put("/:id", authenticateJWT, requirePermission("system:manage_roles"), auditLog('Role', 'UPDATE'), RoleController.updateRole);
router.delete("/:id", authenticateJWT, requirePermission("system:manage_roles"), auditLog('Role', 'DELETE'), RoleController.deleteRole);

export default router;
