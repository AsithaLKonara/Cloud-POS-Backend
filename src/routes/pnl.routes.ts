import { Router } from 'express';
import { PnLController } from '../controllers/pnl.controller';
import { authenticateJWT, requireRole } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();
const controller = new PnLController();

// Canonical Profit and Loss is restricted to Super Admin and Admin (Starter Business+)
router.get('/', authenticateJWT, requireRole('SUPER_ADMIN', 'ADMIN'), requirePlanFeature('ACCOUNTING_FUNDAMENTALS'), controller.getStatement.bind(controller));

export default router;
