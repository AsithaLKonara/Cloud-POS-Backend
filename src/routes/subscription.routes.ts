import { Router } from 'express';
import { SubscriptionController } from '../controllers/subscription.controller';
import { authenticateJWT, requirePermission, requirePlatformAdmin, requireTenantAccess } from '../middlewares/auth.middleware';

const router = Router();
const controller = new SubscriptionController();

// Public Plan Catalog & Demo / Plan Lead Requests
router.get('/plans', (req, res) => controller.getPlans(req, res));
router.post('/plan-requests', (req, res) => controller.createPublicPlanRequest(req, res));

// Platform-Operator Only: SaaS Plan, Requests & Manual Billing Governance
router.get('/plan-requests', authenticateJWT, requirePlatformAdmin, (req, res) => controller.getPlanRequests(req, res));
router.patch('/plan-requests/:requestId', authenticateJWT, requirePlatformAdmin, (req, res) => controller.updatePlanRequestStatus(req, res));
router.post('/plans', authenticateJWT, requirePlatformAdmin, (req, res) => controller.createPlan(req, res));
router.put('/plans/:planKey', authenticateJWT, requirePlatformAdmin, (req, res) => controller.updatePlan(req, res));
router.delete('/plans/:planKey', authenticateJWT, requirePlatformAdmin, (req, res) => controller.deletePlan(req, res));
router.post('/tenants/:tenantId/assign-plan', authenticateJWT, requirePlatformAdmin, (req, res) => controller.assignPlan(req, res));
router.post('/tenants/:tenantId/subscribe', authenticateJWT, requirePlatformAdmin, (req, res) => controller.activateSubscription(req, res));

// Tenant-Scoped Self-Serve Checkout, Plan Requests, Invoices, Trial & Subscription Status
router.post('/tenants/:tenantId/request-plan', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.createTenantPlanRequest(req, res));
router.post('/tenants/:tenantId/checkout', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.initiateCheckout(req, res));
router.get('/tenants/:tenantId/invoices', authenticateJWT, requireTenantAccess('tenantId'), (req, res) => controller.getTenantInvoices(req, res));
router.post('/tenants/:tenantId/trial', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.startTrial(req, res));
router.get('/tenants/:tenantId/status', authenticateJWT, requireTenantAccess('tenantId'), (req, res) => controller.getStatus(req, res));

// Payment Gateway Webhooks (Verified strictly by cryptographic PayHere MD5 or Stripe HMAC signature)
router.post('/webhook/:provider', (req, res) => controller.handleWebhook(req, res));

export default router;
