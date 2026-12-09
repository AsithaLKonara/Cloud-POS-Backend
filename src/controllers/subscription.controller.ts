import { Request, Response } from 'express';
import { SubscriptionService } from '../services/subscription.service';

export class SubscriptionController {
  async getPlans(req: Request, res: Response): Promise<void> {
    try {
      const plans = await SubscriptionService.getPlans();
      res.status(200).json({ success: true, data: plans });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Failed to fetch plans' });
    }
  }

  async createPlan(req: Request, res: Response): Promise<void> {
    try {
      const created = await SubscriptionService.createPlan(req.body);
      res.status(201).json({ success: true, message: `Package "${created.name}" created successfully`, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to create plan' });
    }
  }

  async updatePlan(req: Request, res: Response): Promise<void> {
    try {
      const planKey = req.params.planKey as string;
      const updated = await SubscriptionService.updatePlanPricing(planKey, req.body);
      res.status(200).json({ success: true, message: `Plan ${planKey} updated`, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to update plan' });
    }
  }

  async deletePlan(req: Request, res: Response): Promise<void> {
    try {
      const planKey = req.params.planKey as string;
      const result = await SubscriptionService.deletePlan(planKey);
      res.status(200).json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to delete plan' });
    }
  }

  async assignPlan(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const { planKey, billingCycle = 'MONTHLY', customPriceLkr, taxRate } = req.body;
      if (!planKey) {
        res.status(400).json({ success: false, message: 'planKey is required.' });
        return;
      }
      const result = await SubscriptionService.activateSubscription(tenantId, {
        planKey: planKey.toUpperCase(),
        billingCycle,
        customMonthlyPriceLkr: customPriceLkr,
        ...(typeof taxRate === 'number' ? { taxRate } : {}),
      });
      res.status(200).json({ success: true, message: `Tenant assigned to plan ${planKey}`, data: result });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to assign plan' });
    }
  }

  async startTrial(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const result = await SubscriptionService.start14DayTrial(tenantId);
      res.status(200).json({ success: true, message: '14-Day Free Trial activated', data: result });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to start trial' });
    }
  }

  async activateSubscription(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const result = await SubscriptionService.activateSubscription(tenantId, req.body);
      res.status(200).json({ success: true, message: 'Subscription activated', data: result });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to activate subscription' });
    }
  }

  async initiateCheckout(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const { planKey, billingCycle = 'MONTHLY', provider = 'PAYHERE', taxRate, returnUrl, cancelUrl } = req.body;
      if (!planKey) {
        res.status(400).json({ success: false, message: 'planKey is required.' });
        return;
      }
      const result = await SubscriptionService.initiateCheckout(tenantId, {
        planKey: String(planKey).toUpperCase() as any,
        billingCycle,
        provider,
        taxRate: typeof taxRate === 'number' ? taxRate : undefined,
        returnUrl,
        cancelUrl,
      });
      res.status(200).json({ success: true, data: result });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({ success: false, message: err.message || 'Failed to initiate subscription checkout' });
    }
  }

  async handleWebhook(req: Request, res: Response): Promise<void> {
    try {
      const provider = req.params.provider as string;
      const signatureHeader = (req.headers['stripe-signature'] as string) || undefined;
      const rawBody = (req as any).rawBody as string | undefined;
      const result = await SubscriptionService.handleBillingWebhook(provider, req.body, rawBody, signatureHeader);
      res.status(200).json({ success: true, data: result });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({ success: false, message: err.message || 'Webhook processing failed' });
    }
  }

  async getTenantInvoices(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const result = await SubscriptionService.getTenantInvoices(tenantId);
      res.status(200).json({ success: true, data: result });
    } catch (err: any) {
      res.status(404).json({ success: false, message: err.message || 'Failed to fetch invoices' });
    }
  }

  async getStatus(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const status = await SubscriptionService.getTenantSubscriptionStatus(tenantId);
      res.status(200).json({ success: true, data: status });
    } catch (err: any) {
      res.status(404).json({ success: false, message: err.message || 'Failed to fetch subscription status' });
    }
  }

  async createPublicPlanRequest(req: Request, res: Response): Promise<void> {
    try {
      const created = await SubscriptionService.createPlanRequest({
        ...req.body,
        source: 'LANDING_PAGE',
      });
      res.status(201).json({ success: true, message: 'Plan / demo request submitted', data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to submit request' });
    }
  }

  async createTenantPlanRequest(req: Request, res: Response): Promise<void> {
    try {
      const tenantId = req.params.tenantId as string;
      const user = (req as any).user;
      const created = await SubscriptionService.createPlanRequest({
        ...req.body,
        tenantId,
        source: 'TENANT_UPGRADE',
        name: req.body?.name || user?.name || user?.email || 'Tenant Admin',
        email: req.body?.email || user?.email,
      });
      res.status(201).json({ success: true, message: 'Plan upgrade request submitted', data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to submit plan request' });
    }
  }

  async getPlanRequests(req: Request, res: Response): Promise<void> {
    try {
      const requests = await SubscriptionService.getPlanRequests();
      res.status(200).json({ success: true, data: requests });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Failed to load plan requests' });
    }
  }

  async updatePlanRequestStatus(req: Request, res: Response): Promise<void> {
    try {
      const requestId = req.params.requestId as string;
      const { status, adminNote } = req.body;
      const updated = await SubscriptionService.updatePlanRequestStatus(requestId, status, adminNote);
      res.status(200).json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message || 'Failed to update plan request' });
    }
  }
}
