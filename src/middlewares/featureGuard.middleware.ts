import { Request, Response, NextFunction } from 'express';
import { FeatureFlagService } from '../services/feature-flag.service';

export const PLAN_FEATURE_MATRIX: Record<string, string[]> = {
  // Reference features allowed per subscription tier (canonical entitlements enforced by FeatureFlagService)
  POS_ESSENTIAL: [
    'POS_SALES',
    'THERMAL_PRINTING',
    'BARCODE_THERMAL_PRINT',
    'BASIC_INVENTORY',
    'REPORTS_BASIC',
  ],
  STARTER: [
    'POS_SALES',
    'THERMAL_PRINTING',
    'BARCODE_THERMAL_PRINT',
    'BASIC_INVENTORY',
    'REPORTS_BASIC',
    'INVENTORY_PURCHASING',
    'PURCHASE_ORDERS',
    'SUPPLIERS',
    'ACCOUNTING_FUNDAMENTALS',
    'PNL_REPORTING',
    'EXPENSE_TRACKING',
    'CUSTOMER_CRM',
  ],
  GROWTH: [
    'POS_SALES',
    'THERMAL_PRINTING',
    'BARCODE_THERMAL_PRINT',
    'BASIC_INVENTORY',
    'REPORTS_BASIC',
    'INVENTORY_PURCHASING',
    'PURCHASE_ORDERS',
    'SUPPLIERS',
    'ACCOUNTING_FUNDAMENTALS',
    'PNL_REPORTING',
    'EXPENSE_TRACKING',
    'CUSTOMER_CRM',
    'INTER_BRANCH_TRANSFER',
    'MULTI_BRANCH_TRANSFER',
    'DINING_TABLES',
    'RESTAURANT_KOT_TABLES',
    'SPLIT_BILLS',
    'CUSTOMER_CREDIT',
    'RECIPE_BOM',
    'DOUBLE_ENTRY_GL',
    'ERP_GENERAL_LEDGER',
    'ACCOUNTS_PAYABLE',
    'ACCOUNTS_RECEIVABLE',
    'CYCLE_COUNT',
    'ADVANCED_STOCKTAKING',
    'KOKO_PAYMENT_GATEWAY',
    'LANKA_QR_PAYMENT',
    'SMS_OTP_GATEWAY',
    'INTEGRATIONS_LOCAL',
  ],
  ENTERPRISE: [
    '*', // All features (subject to SuperAdmin global kill-switches and explicit overrides)
  ],
};

/**
 * Middleware factory enforcing live SuperAdmin global kill-switches, per-tenant feature overrides,
 * and subscription tier entitlements via FeatureFlagService. Fails closed on errors.
 */
export function requirePlanFeature(featureKey: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = (req as any).user;
      const isPlatformAdmin = user?.roles?.some((r: string) =>
        ['SUPER_PLATFORM_ADMIN', 'PLATFORM_ADMIN', 'SUPER_ADMIN', 'Super Admin'].includes(r)
      );

      // Platform admins bypass feature guards
      if (isPlatformAdmin) {
        return next();
      }

      const tenantId = (req as any).tenantId || user?.tenantId;
      if (!tenantId) {
        return next();
      }

      const evalResult = await FeatureFlagService.evaluateFeatureAccess(tenantId, featureKey);

      if (evalResult.tenantStatus === 'SUSPENDED' || evalResult.tenantStatus === 'CANCELLED') {
        res.status(403).json({
          success: false,
          message: `Tenant subscription is ${evalResult.tenantStatus.toLowerCase()}.`,
        });
        return;
      }

      if (!evalResult.allowed) {
        res.status(403).json({
          success: false,
          code: 'FEATURE_NOT_PERMITTED',
          message: evalResult.reason
            ? `Feature [${evalResult.canonicalKey}] blocked: ${evalResult.reason}`
            : `Feature [${evalResult.canonicalKey}] is not available on your current plan (${evalResult.tier}).`,
          requiredFeature: featureKey,
          canonicalFeature: evalResult.canonicalKey,
          source: evalResult.source,
          currentTier: evalResult.tier,
        });
        return;
      }

      next();
    } catch (err: any) {
      if (err?.message === 'Tenant not found') {
        res.status(404).json({ success: false, message: 'Tenant not found.' });
        return;
      }
      console.error('Feature guard error:', err);
      res.status(503).json({
        success: false,
        code: 'FEATURE_GUARD_UNAVAILABLE',
        message: 'Unable to verify feature entitlement right now.',
      });
    }
  };
}
