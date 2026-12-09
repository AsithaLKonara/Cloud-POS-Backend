import { Router } from 'express';
import { WarrantyController } from '../controllers/warranty.controller';
import { authenticateJWT, optionalAuth } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();

// Public / Customer / POS Warranty Status Lookup (supports serialNumber, imei, orderNumber, phone)
router.get('/check', optionalAuth, WarrantyController.checkStatus);

// Warranty KPIs & Summary Metrics (Starter Business+)
router.get('/kpis', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.getKPIs);

// Serial Numbers Management
router.get('/serials', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.getSerials);
router.post('/serials', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.registerSerial);
router.post('/serials/bulk', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.bulkRegisterSerials);

// Warranty Claims & Service Job Sheets
router.get('/claims', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.getClaims);
router.post('/claims', optionalAuth, WarrantyController.createClaim);
router.get('/claims/:claimId', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.getClaimById);
router.put('/claims/:claimId/status', authenticateJWT, requirePlanFeature('CUSTOMER_CRM'), WarrantyController.updateClaimStatus);

export default router;
