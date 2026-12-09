import { Router } from 'express';
import {
  getBranches,
  createBranch,
  updateBranch,
  deleteBranch,
  getInventory,
  getStats,
  getTransactions,
  adjustStock,
  getTransfers,
  createTransfer,
  updateTransferStatus,
  createShipment,
  trackShipment,
  reserveStock,
  releaseStock
} from '../controllers/inventory.controller';
import { authenticateJWT, optionalAuth, requirePermission } from '../middlewares/auth.middleware';
import { auditLog } from '../middlewares/audit.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';
import { enforceQuota } from '../middlewares/quota.middleware';

const router = Router();

router.get('/branches', optionalAuth, getBranches);
router.post('/branches', authenticateJWT, requirePermission("branches:create"), enforceQuota('BRANCH'), auditLog('Branch', 'CREATE'), createBranch);
router.put('/branches/:id', authenticateJWT, requirePermission("branches:edit"), auditLog('Branch', 'UPDATE'), updateBranch);
router.delete('/branches/:id', authenticateJWT, requirePermission("branches:delete"), auditLog('Branch', 'DELETE'), deleteBranch);

router.get('/', authenticateJWT, requirePermission("inventory:view_stock"), getInventory);
router.get('/stats', authenticateJWT, requirePermission("inventory:view_stock"), getStats);
router.get('/transactions', authenticateJWT, requirePermission("inventory:view_stock"), getTransactions);
router.post('/adjust', authenticateJWT, requirePermission("inventory:adjust_stock"), auditLog('Inventory', 'UPDATE'), adjustStock);
router.post('/reserve', authenticateJWT, requirePermission("inventory:adjust_stock"), auditLog('Inventory', 'UPDATE'), reserveStock);
router.post('/release', authenticateJWT, requirePermission("inventory:adjust_stock"), auditLog('Inventory', 'UPDATE'), releaseStock);
router.get('/transfers', authenticateJWT, requirePermission("inventory:view_stock"), getTransfers);
router.post('/transfers', authenticateJWT, requirePermission("inventory:stock_transfers"), requirePlanFeature('INTER_BRANCH_TRANSFER'), auditLog('Transfer', 'CREATE'), createTransfer);
router.put('/transfers/:id/status', authenticateJWT, requirePermission("inventory:stock_transfers"), requirePlanFeature('INTER_BRANCH_TRANSFER'), auditLog('Transfer', 'UPDATE'), updateTransferStatus);

// Fardar & Courier Shipping integration (Enterprise Platform)
router.post('/shipping/create', authenticateJWT, requirePermission("shipping:dispatch_fardar"), requirePlanFeature('COURIER_INTEGRATIONS'), auditLog('Shipment', 'CREATE'), createShipment);
router.get('/shipping/:trackingNumber', authenticateJWT, requirePermission("shipping:view_queue"), requirePlanFeature('COURIER_INTEGRATIONS'), trackShipment);

export default router;
