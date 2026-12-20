-- Isolated idempotent PostgreSQL migration for R35-F35 (autonomous-agent)

-- Batch 8 (R35-F31..R35-F35) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_autonomous_agent_runs_f35" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "goal_summary" TEXT NOT NULL,
    "max_steps" INTEGER NOT NULL DEFAULT 8,
    "steps_executed" INTEGER NOT NULL DEFAULT 0,
    "spin_up_ms" INTEGER NOT NULL DEFAULT 620,
    "plan_graph_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_autonomous_agent_runs_f35_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_autonomous_agent_runs_f35_team_id_statu_idx" ON "docusend_papermaker_autonomous_agent_runs_f35"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f35_team_idempotency" ON "docusend_papermaker_autonomous_agent_runs_f35"("team_id", "idempotency_key");
