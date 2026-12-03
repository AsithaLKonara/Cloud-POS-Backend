import { Router } from 'express';
import { TenantController } from '../controllers/tenant.controller';
import { authenticateJWT, requirePermission, requirePlatformAdmin, requireTenantAccess } from '../middlewares/auth.middleware';

const router = Router();
const tenantController = new TenantController();

// Platform-Operator Only: Tenant Provisioning & Global Directory
router.post('/provision', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.provision(req, res));
router.post('/', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.provision(req, res));
router.get('/overview', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.getPlatformOverview(req, res));
router.get('/', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.getAll(req, res));

// Current Tenant Self-Service Profile & Settings
router.get('/current', authenticateJWT, (req, res) => tenantController.getCurrent(req, res));
router.put('/current', authenticateJWT, requirePermission('system:platform_settings'), (req, res) => tenantController.update(req, res));
router.patch('/current', authenticateJWT, requirePermission('system:platform_settings'), (req, res) => tenantController.update(req, res));

// Scoped Tenant Profile & Usage (Tenant Owner/Settings Admin for own tenant, or Platform Admin)
router.get('/:id', authenticateJWT, requireTenantAccess('id'), requirePermission('system:platform_settings'), (req, res) => tenantController.getById(req, res));
router.put('/:id', authenticateJWT, requireTenantAccess('id'), requirePermission('system:platform_settings'), (req, res) => tenantController.update(req, res));
router.patch('/:id', authenticateJWT, requireTenantAccess('id'), requirePermission('system:platform_settings'), (req, res) => tenantController.update(req, res));
router.get('/:id/usage', authenticateJWT, requireTenantAccess('id'), requirePermission('system:platform_settings'), (req, res) => tenantController.getUsage(req, res));

// Platform-Operator Only: Tenant Status & Subscription Tier Governance
router.patch('/:id/status', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.updateStatus(req, res));
router.patch('/:id/plan', authenticateJWT, requirePlatformAdmin, (req, res) => tenantController.updatePlan(req, res));

export default router;
