-- Isolated idempotent PostgreSQL migration for R35-F12 (mcp-gateway)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_mcp_tool_invocations_f12" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "capability_token_hash" TEXT NOT NULL,
    "approval_status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_mcp_tool_invocations_f12_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_mcp_tool_invocations_f12_team_id_status_idx" ON "docusend_papermaker_mcp_tool_invocations_f12"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f12_team_idempotency" ON "docusend_papermaker_mcp_tool_invocations_f12"("team_id", "idempotency_key");
