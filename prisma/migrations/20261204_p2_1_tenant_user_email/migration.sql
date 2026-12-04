-- P2.1: Scope User email uniqueness per tenant (allowing the same email across distinct tenants)
-- while enforcing global uniqueness for platform-level accounts where tenantId IS NULL.

DROP INDEX IF EXISTS "User_email_key";

CREATE UNIQUE INDEX IF NOT EXISTS "User_email_tenantId_key" ON "User"("email", "tenantId");

CREATE INDEX IF NOT EXISTS "User_email_idx" ON "User"("email");

CREATE UNIQUE INDEX IF NOT EXISTS "User_email_platform_null_tenant_key"
  ON "User"("email")
  WHERE "tenantId" IS NULL;
