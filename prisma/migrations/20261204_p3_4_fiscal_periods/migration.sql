-- CreateTable
CREATE TABLE IF NOT EXISTS "FiscalPeriod" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "periodKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LOCKED',
    "lockedById" TEXT,
    "lockedByEmail" TEXT,
    "lockedAt" TIMESTAMP(3),
    "reopenedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FiscalPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FiscalPeriod_tenantId_periodKey_key" ON "FiscalPeriod"("tenantId", "periodKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FiscalPeriod_tenantId_status_startDate_endDate_idx" ON "FiscalPeriod"("tenantId", "status", "startDate", "endDate");
