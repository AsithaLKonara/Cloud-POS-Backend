import prisma from '../config/prisma';
import { requestContext } from '../context/RequestContext';

export interface FeatureDefinition {
  key: string;
  name: string;
  description: string;
  category: 'AI & Automation' | 'Developer & APIs' | 'Fintech & Payments' | 'Enterprise ERP' | 'Supply Chain' | 'Hospitality' | 'Hardware & POS' | 'Communications';
  minTier: 'POS_ESSENTIAL' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';
  defaultEnabled: boolean;
}

/**
 * Legacy route/matrix feature names mapped onto canonical FEATURE_CATALOG keys.
 */
export const FEATURE_KEY_ALIASES: Record<string, string> = {
  DOUBLE_ENTRY_GL: 'ERP_GENERAL_LEDGER',
  ACCOUNTS_PAYABLE: 'ERP_GENERAL_LEDGER',
  ACCOUNTS_RECEIVABLE: 'ERP_GENERAL_LEDGER',
  CYCLE_COUNT: 'ADVANCED_STOCKTAKING',
  INTER_BRANCH_TRANSFER: 'MULTI_BRANCH_TRANSFER',
  DINING_TABLES: 'RESTAURANT_KOT_TABLES',
  SPLIT_BILLS: 'RESTAURANT_KOT_TABLES',
  THERMAL_PRINTING: 'BARCODE_THERMAL_PRINT',
  PURCHASE_ORDERS: 'INVENTORY_PURCHASING',
  SUPPLIERS: 'INVENTORY_PURCHASING',
  PNL_REPORTING: 'ACCOUNTING_FUNDAMENTALS',
  EXPENSE_TRACKING: 'ACCOUNTING_FUNDAMENTALS',
  PAYMENT_GATEWAY_INTEGRATIONS: 'KOKO_PAYMENT_GATEWAY',
};

export const CORE_STARTER_BASELINE_FEATURES = new Set([
  'POS_SALES',
  'BASIC_INVENTORY',
  'REPORTS_BASIC',
  'INTEGRATIONS_LOCAL',
]);

export function resolveCanonicalFeatureKey(rawKey: string): string {
  const normalized = String(rawKey || '').trim().toUpperCase();
  return FEATURE_KEY_ALIASES[normalized] || normalized;
}

export const FEATURE_CATALOG: FeatureDefinition[] = [
  {
    key: 'BARCODE_THERMAL_PRINT',
    name: 'Hardware Thermal & Barcode Print',
    description: 'Zero-click silent thermal receipt printing via hardware bridge service',
    category: 'Hardware & POS',
    minTier: 'POS_ESSENTIAL',
    defaultEnabled: true,
  },
  {
    key: 'INVENTORY_PURCHASING',
    name: 'Inventory & Purchasing',
    description: 'Supplier directories, purchase orders, and stock replenishment workflows',
    category: 'Supply Chain',
    minTier: 'STARTER',
    defaultEnabled: true,
  },
  {
    key: 'ACCOUNTING_FUNDAMENTALS',
    name: 'Accounting Fundamentals',
    description: 'Executive P&L statements, branch expense tracking, and foundational financial summaries',
    category: 'Enterprise ERP',
    minTier: 'STARTER',
    defaultEnabled: true,
  },
  {
    key: 'CUSTOMER_CRM',
    name: 'Customer Management & CRM',
    description: 'Customer profiles, loyalty points, warranty claims, and WhatsApp CRM inbox',
    category: 'Communications',
    minTier: 'STARTER',
    defaultEnabled: true,
  },
  {
    key: 'CUSTOMER_CREDIT',
    name: 'Customer Credit Ledger',
    description: 'Customer credit accounts, split settlements, and debt repayment ledger',
    category: 'Fintech & Payments',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'ERP_GENERAL_LEDGER',
    name: 'Advanced ERP General Ledger & AP/AR',
    description: 'Double-entry bookkeeping, chart of accounts, fiscal locks, VAT/SSCL reports, and AP/AR aging',
    category: 'Enterprise ERP',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'ADVANCED_STOCKTAKING',
    name: 'Advanced Physical Stocktaking',
    description: 'Multi-device barcode counting sessions, discrepancy variance auditing, and write-offs',
    category: 'Supply Chain',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'MULTI_BRANCH_TRANSFER',
    name: 'Multi-Branch Management & Transfers',
    description: 'Branch-to-branch transfer requisitions, dispatch manifests, and receipt verification',
    category: 'Supply Chain',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'RESTAURANT_KOT_TABLES',
    name: 'Restaurant KOT & Split Billing',
    description: 'Floor plan table layout management, KOT routing, and N-way split billing',
    category: 'Hospitality',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'RECIPE_BOM',
    name: 'Bill of Materials & Recipes',
    description: 'Automated multi-ingredient manufacturing recipes and POS BOM stock deductions',
    category: 'Enterprise ERP',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'KOKO_PAYMENT_GATEWAY',
    name: 'Payment Gateway Integrations (Koko / PayHere)',
    description: 'External card & BNPL 3-installment gateways for POS and online checkouts',
    category: 'Fintech & Payments',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'LANKA_QR_PAYMENT',
    name: 'LankaQR Payment Engine',
    description: 'Central Bank of Sri Lanka EMVCo standard dynamic LankaQR generation',
    category: 'Fintech & Payments',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'SMS_OTP_GATEWAY',
    name: 'Automated SMS & Messaging Gateway',
    description: 'Customer digital receipt notifications, WhatsApp triggers, and OTP verification',
    category: 'Communications',
    minTier: 'GROWTH',
    defaultEnabled: true,
  },
  {
    key: 'BATCH_EXPIRY_TRACKING',
    name: 'Batch & Expiry Tracking (FEFO/FIFO)',
    description: 'Automated lot/batch inventory control, expiry alerts, and FEFO stock depletion',
    category: 'Supply Chain',
    minTier: 'ENTERPRISE',
    defaultEnabled: true,
  },
  {
    key: 'HEADLESS_DEVELOPER_API',
    name: 'Headless Web APIs & Webhooks',
    description: 'External eCommerce storefront, webhooks, and REST API access with API key governance',
    category: 'Developer & APIs',
    minTier: 'ENTERPRISE',
    defaultEnabled: true,
  },
  {
    key: 'COURIER_INTEGRATIONS',
    name: 'Courier & Dispatch Integrations',
    description: 'Automated dispatch and status webhooks for Fardar, Koombiyo, PromptX, and Domex',
    category: 'Supply Chain',
    minTier: 'ENTERPRISE',
    defaultEnabled: true,
  },
  {
    key: 'GEMINI_AI_COPILOT',
    name: 'Gemini AI Copilot & Operations Suite',
    description: 'Natural language inventory, sales analytics, RAG chat assistant, and priority enterprise tooling',
    category: 'AI & Automation',
    minTier: 'ENTERPRISE',
    defaultEnabled: true,
  },
];

const TIER_LEVELS: Record<string, number> = {
  FREE_TRIAL: 1,
  POS_ESSENTIAL: 1,
  ESSENTIAL: 1,
  STARTER: 2,
  STANDARD: 3,
  GROWTH: 3,
  PRO: 3,
  PROFESSIONAL: 3,
  ENTERPRISE: 4,
};

export class FeatureFlagService {
  /**
   * Get all global feature flags with their current platform status
   */
  static async getAllGlobalFlags() {
    let settings: Array<{ key: string; value: string }> = [];
    if (typeof (prisma as any).setting?.findMany === 'function') {
      const store = requestContext.getStore();
      const runGlobalRead = () =>
        prisma.setting.findMany({
          where: {
            group: 'feature_flags',
          },
        });

      settings = store
        ? await requestContext.run({ ...store, isPlatformAdmin: true, tenantId: null }, runGlobalRead)
        : await runGlobalRead();
    }

    const settingsMap = new Map<string, string>();
    for (const s of settings) {
      settingsMap.set(s.key, s.value);
    }

    return FEATURE_CATALOG.map((def) => {
      const settingKey = `flag:${def.key}`;
      const rawVal = settingsMap.get(settingKey);
      const isGloballyEnabled = rawVal !== undefined ? rawVal === 'true' : def.defaultEnabled;

      return {
        ...def,
        isGloballyEnabled,
        settingKey,
      };
    });
  }

  /**
   * SuperAdmin toggle for a global master switch
   */
  static async updateGlobalFlag(key: string, isEnabled: boolean, superAdminUser: any) {
    const featureDef = FEATURE_CATALOG.find((f) => f.key === key);
    if (!featureDef) {
      throw new Error(`Unknown feature flag: ${key}`);
    }

    const settingKey = `flag:${key}`;
    const prev = await prisma.setting.findUnique({
      where: { key: settingKey },
    });

    const updated = await prisma.setting.upsert({
      where: { key: settingKey },
      update: {
        value: String(isEnabled),
        type: 'boolean',
        group: 'feature_flags',
        description: `Master switch for ${featureDef.name}`,
        updatedAt: new Date(),
      },
      create: {
        key: settingKey,
        value: String(isEnabled),
        type: 'boolean',
        group: 'feature_flags',
        description: `Master switch for ${featureDef.name}`,
        isPublic: true,
      },
    });

    // Record audit event
    await prisma.auditLog.create({
      data: {
        userId: superAdminUser?.id,
        action: 'SUPERADMIN_UPDATE_GLOBAL_FEATURE_FLAG',
        entity: 'FEATURE_FLAG',
        entityId: key,
        oldData: { isEnabled: prev ? prev.value === 'true' : featureDef.defaultEnabled },
        newData: { isEnabled },
        userAgent: 'SuperAdmin Web Console',
      },
    });

    return {
      ...featureDef,
      isGloballyEnabled: isEnabled,
      settingKey,
      updatedAt: updated.updatedAt,
    };
  }

  /**
   * Get calculated entitlements for a specific tenant
   */
  static async getTenantEntitlements(tenantId: string) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        subscriptionTier: true,
        settings: true,
      },
    });

    if (!tenant) {
      throw new Error('Tenant not found');
    }

    const globalFlags = await this.getAllGlobalFlags();
    const globalFlagsMap = new Map<string, boolean>();
    for (const f of globalFlags) {
      globalFlagsMap.set(f.key, f.isGloballyEnabled);
    }

    const tenantSettings = (tenant.settings as any) || {};
    const featureOverrides: Record<string, boolean | null> = tenantSettings.featureOverrides || {};

    const tenantTier = (tenant.subscriptionTier || 'STARTER').toUpperCase();
    const tenantTierLevel = TIER_LEVELS[tenantTier] ?? 1;

    const entitlements = FEATURE_CATALOG.map((def) => {
      const isGloballyEnabled = globalFlagsMap.get(def.key) ?? def.defaultEnabled;
      const override = featureOverrides[def.key];
      const minLevel = TIER_LEVELS[def.minTier] ?? 1;
      const tierIncluded = tenantTierLevel >= minLevel;

      let effective = false;
      let source: 'GLOBAL_DISABLED' | 'OVERRIDE_ENABLED' | 'OVERRIDE_DISABLED' | 'TIER_INCLUDED' | 'TIER_EXCLUDED' = 'TIER_EXCLUDED';
      let reason = '';

      if (!isGloballyEnabled) {
        effective = false;
        source = 'GLOBAL_DISABLED';
        reason = 'Platform master switch is currently disabled by Super Admin';
      } else if (override === true) {
        effective = true;
        source = 'OVERRIDE_ENABLED';
        reason = 'Explicit override grant for this tenant';
      } else if (override === false) {
        effective = false;
        source = 'OVERRIDE_DISABLED';
        reason = 'Explicit override revocation for this tenant';
      } else {
        effective = tierIncluded;
        source = tierIncluded ? 'TIER_INCLUDED' : 'TIER_EXCLUDED';
        reason = tierIncluded
          ? `Included with ${tenantTier} subscription tier`
          : `Requires ${def.minTier} tier or higher`;
      }

      return {
        key: def.key,
        name: def.name,
        description: def.description,
        category: def.category,
        minTier: def.minTier,
        isGloballyEnabled,
        override: override ?? null, // true, false, or null (inherited)
        tierIncluded,
        effective,
        source,
        reason,
      };
    });

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status || 'ACTIVE',
        subscriptionTier: tenant.subscriptionTier,
      },
      entitlements,
      overrides: featureOverrides,
    };
  }

  /**
   * SuperAdmin update per-tenant entitlement overrides
   */
  static async updateTenantEntitlements(
    tenantId: string,
    overrides: Record<string, boolean | null>,
    superAdminUser: any
  ) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, name: true, settings: true },
    });

    if (!tenant) {
      throw new Error('Tenant not found');
    }

    const currentSettings = (tenant.settings as any) || {};
    const currentOverrides = currentSettings.featureOverrides || {};

    // Clean overrides: retain only valid keys from FEATURE_CATALOG and boolean values; null deletes override
    const updatedOverrides: Record<string, boolean> = { ...currentOverrides };
    for (const [key, val] of Object.entries(overrides)) {
      if (!FEATURE_CATALOG.some((f) => f.key === key)) continue;
      if (val === true || val === false) {
        updatedOverrides[key] = val;
      } else if (val === null || val === undefined) {
        delete updatedOverrides[key];
      }
    }

    const newSettings = {
      ...currentSettings,
      featureOverrides: updatedOverrides,
    };

    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        settings: newSettings,
      },
    });

    // Record audit event
    await prisma.auditLog.create({
      data: {
        userId: superAdminUser?.id,
        tenantId,
        action: 'SUPERADMIN_UPDATE_TENANT_ENTITLEMENTS',
        entity: 'TENANT',
        entityId: tenantId,
        oldData: { featureOverrides: currentOverrides },
        newData: { featureOverrides: updatedOverrides },
        userAgent: 'SuperAdmin Web Console',
      },
    });

    return this.getTenantEntitlements(tenantId);
  }

  /**
   * Evaluates authoritative feature access for a tenant across:
   * 1) Global SuperAdmin kill switches, 2) Per-tenant overrides, 3) Subscription tier matrix.
   */
  static async evaluateFeatureAccess(tenantId: string, rawFeatureKey: string): Promise<{
    allowed: boolean;
    canonicalKey: string;
    tier: string;
    tenantStatus: string;
    source: 'GLOBAL_DISABLED' | 'OVERRIDE_ENABLED' | 'OVERRIDE_DISABLED' | 'TIER_INCLUDED' | 'TIER_EXCLUDED' | 'BASELINE';
    reason: string;
  }> {
    const canonicalKey = resolveCanonicalFeatureKey(rawFeatureKey);
    const entitlements = await this.getTenantEntitlements(tenantId);
    const tier = (entitlements.tenant.subscriptionTier || 'STARTER').toUpperCase();
    const tenantStatus = String((entitlements.tenant as any).status || 'ACTIVE').toUpperCase();

    const item = entitlements.entitlements.find((e) => e.key === canonicalKey);
    if (item) {
      return {
        allowed: item.effective,
        canonicalKey,
        tier,
        tenantStatus,
        source: item.source,
        reason: item.reason,
      };
    }

    if (CORE_STARTER_BASELINE_FEATURES.has(canonicalKey)) {
      return {
        allowed: true,
        canonicalKey,
        tier,
        tenantStatus,
        source: 'BASELINE',
        reason: 'Core POS baseline feature',
      };
    }

    return {
      allowed: false,
      canonicalKey,
      tier,
      tenantStatus,
      source: 'TIER_EXCLUDED',
      reason: `Feature [${canonicalKey}] is not enabled in FEATURE_CATALOG.`,
    };
  }

  /**
   * Check if a specific feature is currently available to a tenant
   */
  static async isFeatureAllowed(tenantId: string, featureKey: string): Promise<boolean> {
    const res = await this.evaluateFeatureAccess(tenantId, featureKey);
    return res.allowed;
  }
}

