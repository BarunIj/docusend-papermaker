-- Isolated idempotent PostgreSQL migration for R35-F29 (voice-multimodal)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_audio_media_sessions_f29" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "voice_profile" TEXT NOT NULL DEFAULT 'narrator_neutral',
    "codec" TEXT NOT NULL DEFAULT 'OPUS',
    "ttfa_ms" INTEGER NOT NULL DEFAULT 140,
    "vad_enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_audio_media_sessions_f29_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_audio_media_sessions_f29_team_id_locale_idx" ON "docusend_papermaker_audio_media_sessions_f29"("team_id", "locale");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f29_team_idempotency" ON "docusend_papermaker_audio_media_sessions_f29"("team_id", "idempotency_key");
