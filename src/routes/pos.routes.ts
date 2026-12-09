import { Router } from 'express';
import * as posController from '../controllers/pos.controller';
import { authenticateJWT, requirePermission } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();

// Sessions
router.post('/sessions/open', authenticateJWT, requirePermission("pos:shift_open_close"), posController.openSession);
router.post('/sessions/close', authenticateJWT, requirePermission("pos:shift_open_close"), posController.closeSession);
router.post('/sessions/cash-in', authenticateJWT, requirePermission("pos:shift_open_close"), posController.cashIn);
router.post('/sessions/cash-drop', authenticateJWT, requirePermission("pos:shift_open_close"), posController.cashDrop);
router.post('/manager-pin/verify', authenticateJWT, posController.verifyManagerPin);
router.get('/sessions/current', authenticateJWT, posController.getCurrentSession);
router.get('/sessions/current/expected-closing', authenticateJWT, posController.getExpectedClosing);
router.get('/sessions/summary', authenticateJWT, posController.getSessionSummary);

// Vouchers
router.post('/vouchers/generate', authenticateJWT, requirePermission("pos:sales_mode"), posController.generateVoucher);
router.get('/vouchers/:code', authenticateJWT, posController.validateVoucher);

// Orders & Bill Splitting
router.post('/orders', authenticateJWT, requirePermission("pos:sales_mode"), posController.processPosOrder);
router.post('/orders/:id/split-evenly', authenticateJWT, requirePermission("pos:sales_mode"), requirePlanFeature('SPLIT_BILLS'), posController.splitOrderEvenly);
router.post('/orders/:id/split-items', authenticateJWT, requirePermission("pos:sales_mode"), requirePlanFeature('SPLIT_BILLS'), posController.splitOrderByItems);
router.get('/orders/:id/receipt', authenticateJWT, posController.getOrderReceipt);

// Tables & Service Stations
router.get('/tables', authenticateJWT, posController.getTables);
router.post('/tables', authenticateJWT, requirePermission("pos:sales_mode"), requirePlanFeature('DINING_TABLES'), posController.createTable);
router.patch('/tables/:id/status', authenticateJWT, requirePermission("pos:sales_mode"), requirePlanFeature('DINING_TABLES'), posController.updateTableStatus);

// Customer Credit & Debt Settlements (Growth Store+)
router.get('/customers/:id/credit', authenticateJWT, requirePlanFeature('CUSTOMER_CREDIT'), posController.getCustomerCreditLedger);
router.post('/customers/:id/settle-credit', authenticateJWT, requirePermission("pos:sales_mode"), requirePlanFeature('CUSTOMER_CREDIT'), posController.settleCustomerCredit);

// Held / Suspended Carts
router.post('/carts/hold', authenticateJWT, requirePermission("pos:sales_mode"), posController.holdCart);
router.get('/carts/held', authenticateJWT, requirePermission("pos:sales_mode"), posController.getHeldCarts);
router.post('/carts/recall/:id', authenticateJWT, requirePermission("pos:sales_mode"), posController.recallHeldCart);
router.delete('/carts/held/:id', authenticateJWT, requirePermission("pos:sales_mode"), posController.discardHeldCart);

export default router;

