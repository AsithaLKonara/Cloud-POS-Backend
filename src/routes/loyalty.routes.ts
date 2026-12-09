import { Router } from 'express';
import { getMyLoyalty, getLoyaltyMembers, getLoyaltyKpis } from '../controllers/loyalty.controller';
import { authenticateJWT, requireRole } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();

router.get('/me', authenticateJWT, getMyLoyalty);

// Admin routes (Starter Business+)
router.get('/members', authenticateJWT, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePlanFeature('CUSTOMER_CRM'), getLoyaltyMembers);
router.get('/kpis', authenticateJWT, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePlanFeature('CUSTOMER_CRM'), getLoyaltyKpis);

export default router;
