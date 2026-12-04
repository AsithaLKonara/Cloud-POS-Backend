import { Router } from 'express';
import * as erpController from '../controllers/erp.controller';
import { authenticateJWT, requirePermission } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();

// General Ledger (GL)
router.post('/gl/accounts/init', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.initChartOfAccounts);
router.get('/gl/accounts', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.getChartOfAccounts);
router.get('/gl/journals', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.getJournalEntries);
router.post('/gl/journals', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.postJournalEntry);
router.get('/gl/trial-balance', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.getTrialBalance);
router.get('/gl/balance-sheet', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.getBalanceSheet);
router.get('/gl/fiscal-periods', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.listFiscalPeriods);
router.post('/gl/fiscal-periods/lock', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.lockFiscalPeriod);
router.post('/gl/fiscal-periods/unlock', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.unlockFiscalPeriod);
router.get('/tax/vat-sscl-report', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('DOUBLE_ENTRY_GL'), erpController.getVatSsclReport);

// Accounts Payable (AP)
router.post('/ap/bills', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_PAYABLE'), erpController.createVendorBill);
router.get('/ap/bills', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_PAYABLE'), erpController.getVendorBills);
router.post('/ap/payments', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_PAYABLE'), erpController.recordVendorPayment);
router.get('/ap/aging', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_PAYABLE'), erpController.getApAgingReport);

// Accounts Receivable (AR)
router.post('/ar/invoices', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_RECEIVABLE'), erpController.createSalesInvoice);
router.get('/ar/invoices', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_RECEIVABLE'), erpController.getSalesInvoices);
router.post('/ar/payments', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_RECEIVABLE'), erpController.recordCustomerPayment);
router.get('/ar/aging', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_RECEIVABLE'), erpController.getArAgingReport);
router.post('/ar/invoices/:invoiceId/whatsapp-reminder', authenticateJWT, requirePermission('reports:view_financial'), requirePlanFeature('ACCOUNTS_RECEIVABLE'), erpController.sendWhatsAppArReminder);

// Bill of Materials (BOM)
router.post('/bom', authenticateJWT, requirePermission('products:edit'), requirePlanFeature('RECIPE_BOM'), erpController.upsertBom);
router.get('/bom/:variantId', authenticateJWT, requirePermission('inventory:view_stock', 'products:edit'), requirePlanFeature('RECIPE_BOM'), erpController.getBomForVariant);

// Stocktaking / Cycle Counting
router.post('/stocktaking/start', authenticateJWT, requirePermission('inventory:adjust_stock'), requirePlanFeature('CYCLE_COUNT'), erpController.startStocktake);
router.get('/stocktaking', authenticateJWT, requirePermission('inventory:view_stock'), requirePlanFeature('CYCLE_COUNT'), erpController.getStocktakeSessions);
router.get('/stocktaking/:id', authenticateJWT, requirePermission('inventory:view_stock'), requirePlanFeature('CYCLE_COUNT'), erpController.getStocktakeSession);
router.post('/stocktaking/:id/counts', authenticateJWT, requirePermission('inventory:adjust_stock'), requirePlanFeature('CYCLE_COUNT'), erpController.recordStocktakeCounts);
router.post('/stocktaking/:id/reconcile', authenticateJWT, requirePermission('inventory:adjust_stock'), requirePlanFeature('CYCLE_COUNT'), erpController.reconcileStocktake);

export default router;
