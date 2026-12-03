import { Router } from 'express';
import {
  handleWebhook,
  getPaymentTransactions,
  getPaymentTransactionById,
  processTransactionRefund,
  getPaymentKpis,
  retryPayment,
  getPaymentMethods,
  getPaymentStatus,
  handlePaymentReturn,
  handlePaymentCancel,
} from '../controllers/payment.controller';
import { authenticateJWT, requirePermission } from '../middlewares/auth.middleware';

const router = Router();

// Endpoint for payment gateway webhooks
router.post('/webhook/:provider', handleWebhook);

// Endpoints for BNPL provider redirects
router.get('/return', handlePaymentReturn);
router.get('/cancel', handlePaymentCancel);

// Endpoint for retrying a failed payment
router.post('/retry/:orderNumber', retryPayment);

router.get('/', authenticateJWT, requirePermission('payments:view_transactions'), getPaymentTransactions);
router.get('', authenticateJWT, requirePermission('payments:view_transactions'), getPaymentTransactions);
router.get('/transactions', authenticateJWT, requirePermission('payments:view_transactions'), getPaymentTransactions);
router.get('/transactions/:id', authenticateJWT, requirePermission('payments:view_transactions'), getPaymentTransactionById);
router.post('/transactions/:id/refund', authenticateJWT, requirePermission('payments:process_refund'), processTransactionRefund);
router.get('/kpis', authenticateJWT, requirePermission('payments:view_transactions'), getPaymentKpis);
router.get('/methods', getPaymentMethods);
router.get('/status/:orderNumber', getPaymentStatus);

export default router;
