-- AlterTable
ALTER TABLE "CapTableSandboxModel" ADD COLUMN     "ownerId" TEXT;

-- AddForeignKey
ALTER TABLE "CapTableSandboxModel" ADD CONSTRAINT "CapTableSandboxModel_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
