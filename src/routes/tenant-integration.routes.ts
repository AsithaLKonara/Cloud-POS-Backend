import { Router } from 'express';
import { TenantIntegrationController } from '../controllers/tenant-integration.controller';
import { WhatsAppWebhookController } from '../controllers/whatsapp-webhook.controller';
import { authenticateJWT, requirePermission, requireTenantAccess } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();
const controller = new TenantIntegrationController();
const webhookController = new WhatsAppWebhookController();

// Meta WhatsApp Cloud API Public Webhooks (verified via Meta token / HMAC signature)
router.get('/whatsapp/webhook', (req, res) => webhookController.verifyWebhook(req, res));
router.post('/whatsapp/webhook', (req, res) => webhookController.handleIncoming(req, res));

// Tenant-Scoped Encrypted Integration Credentials Management
router.get('/:tenantId', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.getIntegrations(req, res));
router.put('/:tenantId/payments/:gateway', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), requirePlanFeature('KOKO_PAYMENT_GATEWAY'), (req, res) => controller.updatePaymentGateway(req, res));
router.put('/:tenantId/couriers/:courier', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), requirePlanFeature('COURIER_INTEGRATIONS'), (req, res) => controller.updateCourier(req, res));
router.put('/:tenantId/messaging/:provider', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), requirePlanFeature('SMS_OTP_GATEWAY'), (req, res) => controller.updateMessaging(req, res));
router.post('/:tenantId/whatsapp/test-message', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), requirePlanFeature('SMS_OTP_GATEWAY'), (req, res) => controller.sendTestWhatsAppMessage(req, res));
router.post('/:tenantId/test', authenticateJWT, requireTenantAccess('tenantId'), requirePermission('system:platform_settings'), (req, res) => controller.testConnection(req, res));

export default router;
