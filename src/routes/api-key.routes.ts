import { Router } from 'express';
import { ApiKeyController } from '../controllers/api-key.controller';
import { authenticateJWT, requirePermission, requireTenantAccess } from '../middlewares/auth.middleware';

const router = Router();
const controller = new ApiKeyController();

// All management routes require authenticated tenant admin with strict tenant ownership check
router.use(authenticateJWT);

router.get('/:tenantId', requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.listKeys(req, res));
router.post('/:tenantId', requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.createKey(req, res));
router.delete('/:tenantId/:id', requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.revokeKey(req, res));

export default router;
