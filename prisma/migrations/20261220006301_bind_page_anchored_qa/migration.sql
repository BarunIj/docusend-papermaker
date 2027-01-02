BEGIN;
-- AlterTable
ALTER TABLE "docusend_papermaker_page_anchored_qa_f63" ADD COLUMN     "roomId" TEXT,
ADD COLUMN     "versionId" TEXT;

-- CreateTable
CREATE TABLE "PageQuestionReply" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checksum" TEXT NOT NULL,

    CONSTRAINT "PageQuestionReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PageQuestionReply_threadId_revision_key" ON "PageQuestionReply"("threadId", "revision");

-- CreateIndex
CREATE INDEX "docusend_papermaker_page_anchored_qa_f63_team_id_roomId_idx" ON "docusend_papermaker_page_anchored_qa_f63"("team_id", "roomId");

-- CreateIndex
CREATE UNIQUE INDEX "docusend_papermaker_page_anchored_qa_f63_team_id_id_key" ON "docusend_papermaker_page_anchored_qa_f63"("team_id", "id");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_page_anchored_qa_f63" ADD CONSTRAINT "docusend_papermaker_page_anchored_qa_f63_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PageQuestionReply" ADD CONSTRAINT "PageQuestionReply_teamId_threadId_fkey" FOREIGN KEY ("teamId", "threadId") REFERENCES "docusend_papermaker_page_anchored_qa_f63"("team_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
