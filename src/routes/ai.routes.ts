import { Router } from 'express';
import * as aiController from '../controllers/ai.controller';
import { authenticateJWT } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();

// Chat & Q&A AI Support Assistant (Tenant-isolated + SuperAdmin Feature-Flag enforced)
router.post('/chat', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.chatWithAi);
router.get('/suggested-prompts', authenticateJWT, aiController.getSuggestedPrompts);

// Tenant-specific knowledge base management (isolated per tenant)
router.get('/knowledge', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.getTenantKnowledge);
router.post('/knowledge', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.addTenantKnowledge);
router.delete('/knowledge/:id', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.deleteTenantKnowledge);

// AI Integration & Gemini API Configuration
router.get('/config', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.getAiConfig);
router.put('/config', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.updateAiConfig);
router.get('/models', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.getAvailableModels);
router.post('/test', authenticateJWT, requirePlanFeature('GEMINI_AI_COPILOT'), aiController.testAiConnection);

export default router;

