CREATE TABLE "DataroomReadiness" (
  "dataroomId" TEXT NOT NULL,
  "checklist" JSONB NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DataroomReadiness_pkey" PRIMARY KEY ("dataroomId"),
  CONSTRAINT "DataroomReadiness_dataroomId_fkey" FOREIGN KEY ("dataroomId")
    REFERENCES "Dataroom"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
