-- CreateTable
CREATE TABLE "WorkspaceReceipt" (
    "teamId" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceReceipt_pkey" PRIMARY KEY ("teamId","feature","key")
);

-- CreateTable
CREATE TABLE "WorkspaceWindow" (
    "teamId" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "start" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "count" INTEGER NOT NULL,

    CONSTRAINT "WorkspaceWindow_pkey" PRIMARY KEY ("teamId","feature")
);

-- CreateIndex
CREATE INDEX "WorkspaceReceipt_teamId_feature_createdAt_idx" ON "WorkspaceReceipt"("teamId", "feature", "createdAt");

-- AddForeignKey
ALTER TABLE "WorkspaceReceipt" ADD CONSTRAINT "WorkspaceReceipt_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceWindow" ADD CONSTRAINT "WorkspaceWindow_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
