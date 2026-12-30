-- CreateTable
CREATE TABLE "RingConnection" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "refreshToken" TEXT NOT NULL,
    "seedTokenHash" TEXT,
    "pushCredentials" JSONB,
    "snoozedUntil" TIMESTAMP(3),
    "lastPersonAlertAt" TIMESTAMP(3),
    "lastConnectedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RingConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CameraEvent" (
    "id" TEXT NOT NULL,
    "cameraId" TEXT NOT NULL,
    "cameraName" TEXT NOT NULL,
    "trigger" TEXT NOT NULL DEFAULT 'motion',
    "classification" TEXT NOT NULL,
    "species" TEXT,
    "summary" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "snapshotPath" TEXT NOT NULL,
    "clipPath" TEXT,
    "stayActive" BOOLEAN NOT NULL DEFAULT false,
    "alertSent" BOOLEAN NOT NULL DEFAULT false,
    "alertChannels" TEXT,
    "questionId" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CameraEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CameraEvent_classification_createdAt_idx" ON "CameraEvent"("classification", "createdAt");

-- CreateIndex
CREATE INDEX "CameraEvent_cameraId_createdAt_idx" ON "CameraEvent"("cameraId", "createdAt");

-- CreateIndex
CREATE INDEX "CameraEvent_createdAt_idx" ON "CameraEvent"("createdAt");
