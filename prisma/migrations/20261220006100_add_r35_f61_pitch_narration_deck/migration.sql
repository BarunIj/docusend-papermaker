-- Isolated idempotent PostgreSQL migration for R35-F61 (pitch-narration-deck)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_pitch_narration_f61" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "media_stream_url" TEXT NOT NULL,
    "chapters_json" JSONB NOT NULL,
    "watermarked_stream" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_pitch_narration_f61_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_pitch_narration_f61_team_id_document_id_idx" ON "docusend_papermaker_pitch_narration_f61"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f61_team_idempotency" ON "docusend_papermaker_pitch_narration_f61"("team_id", "idempotency_key");
