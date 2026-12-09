import { Router } from 'express';
import { ExpenseController } from '../controllers/expense.controller';
import { authenticateJWT, requireRole } from '../middlewares/auth.middleware';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';

const router = Router();
const controller = new ExpenseController();

// Expenses can be viewed by Admin, Superadmin, and Branch Managers (Starter Business+)
router.get('/', authenticateJWT, requireRole('ADMIN', 'SUPER_ADMIN', 'BRANCH_MANAGER'), requirePlanFeature('ACCOUNTING_FUNDAMENTALS'), controller.getExpenses.bind(controller));
router.get('/summary', authenticateJWT, requireRole('ADMIN', 'SUPER_ADMIN', 'BRANCH_MANAGER'), requirePlanFeature('ACCOUNTING_FUNDAMENTALS'), controller.getSummary.bind(controller));

// Expenses can be created by Branch Managers and Admins
router.post('/', authenticateJWT, requireRole('ADMIN', 'SUPER_ADMIN', 'BRANCH_MANAGER'), requirePlanFeature('ACCOUNTING_FUNDAMENTALS'), controller.createExpense.bind(controller));

// Deletion restricted to Super Admin and Admin
router.delete('/:id', authenticateJWT, requireRole('ADMIN', 'SUPER_ADMIN'), requirePlanFeature('ACCOUNTING_FUNDAMENTALS'), controller.deleteExpense.bind(controller));

export default router;
