import { Router } from 'express';
import { SubscriptionController } from '../controllers/subscription.controller';
import { authenticateJWT, requirePermission, requirePlatformAdmin, requireTenantAccess } from '../middlewares/auth.middleware';

const router = Router();
const controller = new SubscriptionController();

// Public Plan Catalog Query
router.get('/plans', (req, res) => controller.getPlans(req, res));

// Platform-Operator Only: SaaS Plan & Manual Billing Governance
router.post('/plans', authenticateJWT, requirePlatformAdmin, (req, res) => controller.createPlan(req, res));
router.put('/plans/:planKey', authenticateJWT, requirePlatformAdmin, (req, res) => controller.updatePlan(req, res));
router.delete('/plans/:planKey', authenticateJWT, requirePlatformAdmin, (req, res) => controller.deletePlan(req, res));
router.post('/tenants/:tenantId/assign-plan', authenticateJWT, requirePlatformAdmin, (req, res) => controller.assignPlan(req, res));
router.post('/tenants/:tenantId/subscribe', authenticateJWT, requirePlatformAdmin, (req, res) => controller.activateSubscription(req, res));

// Tenant-Scoped Self-Serve Checkout, Invoices, Trial & Subscription Status
router.post('/tenants/:tenantId/checkout', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.initiateCheckout(req, res));
router.get('/tenants/:tenantId/invoices', authenticateJWT, requireTenantAccess('tenantId'), (req, res) => controller.getTenantInvoices(req, res));
router.post('/tenants/:tenantId/trial', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.startTrial(req, res));
router.get('/tenants/:tenantId/status', authenticateJWT, requireTenantAccess('tenantId'), (req, res) => controller.getStatus(req, res));

// Payment Gateway Webhooks (Verified strictly by cryptographic PayHere MD5 or Stripe HMAC signature)
router.post('/webhook/:provider', (req, res) => controller.handleWebhook(req, res));

export default router;
