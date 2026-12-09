import { Router } from "express";
import {
  getCustomers,
  getCustomerById,
  createCustomer,
  updateCustomer,
  sendWhatsAppStatement,
  sendWhatsAppReorder
} from "../controllers/customer.controller";
import { CrmInboxController } from "../controllers/crm-inbox.controller";
import { authenticateJWT, requirePermission } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();
const inboxController = new CrmInboxController();

// Customer Management & CRM requires Starter Business plan or higher
router.use(authenticateJWT, requirePlanFeature('CUSTOMER_CRM'));

// Omnichannel CRM Live WhatsApp Inbox
router.get("/inbox/threads", (req, res) => inboxController.getThreads(req, res));
router.get("/inbox/threads/:phone", (req, res) => inboxController.getThreadMessages(req, res));
router.post("/inbox/threads/:phone/reply", (req, res) => inboxController.sendReply(req, res));

router.get("/", requirePermission("customers:view"), getCustomers);
router.get("/:id", requirePermission("customers:view"), getCustomerById);
router.post("/", requirePermission("customers:edit"), createCustomer);
router.put("/:id", requirePermission("customers:edit"), updateCustomer);
router.post("/:id/whatsapp-statement", sendWhatsAppStatement);
router.post("/:id/whatsapp-reorder", sendWhatsAppReorder);

export default router;
