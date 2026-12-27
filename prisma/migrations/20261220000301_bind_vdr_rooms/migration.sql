BEGIN;
-- DropForeignKey
ALTER TABLE "docusend_papermaker_f03_delta_snapshots" DROP CONSTRAINT "docusend_papermaker_f03_delta_snapshots_roomId_fkey";

-- DropIndex
DROP INDEX "docusend_papermaker_f03_delta_snapshots_teamId_roomId_lampo_idx";

-- AlterTable
ALTER TABLE "docusend_papermaker_core_f03_state_f03" ADD COLUMN     "dataroomId" TEXT;

-- CreateTable
CREATE TABLE "VdrSyncCircuit" (
    "teamId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failures" INTEGER NOT NULL DEFAULT 1,
    "retryAt" TIMESTAMP(3),

    CONSTRAINT "VdrSyncCircuit_pkey" PRIMARY KEY ("teamId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Dataroom_teamId_id_key" ON "Dataroom"("teamId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "docusend_papermaker_core_f03_state_f03_teamId_id_key" ON "docusend_papermaker_core_f03_state_f03"("teamId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "docusend_papermaker_core_f03_state_f03_teamId_dataroomId_key" ON "docusend_papermaker_core_f03_state_f03"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX "docusend_papermaker_f03_delta_snapshots_teamId_roomId_lampo_key" ON "docusend_papermaker_f03_delta_snapshots"("teamId", "roomId", "lamportClock");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_core_f03_state_f03" ADD CONSTRAINT "docusend_papermaker_core_f03_state_f03_teamId_dataroomId_fkey" FOREIGN KEY ("teamId", "dataroomId") REFERENCES "Dataroom"("teamId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f03_delta_snapshots" ADD CONSTRAINT "docusend_papermaker_f03_delta_snapshots_teamId_roomId_fkey" FOREIGN KEY ("teamId", "roomId") REFERENCES "docusend_papermaker_core_f03_state_f03"("teamId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "VdrSyncCircuit" ADD CONSTRAINT "VdrSyncCircuit_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep old snapshots for controlled reconciliation. Never infer a binding
-- from a non-unique name. From this migration onward all writes need a parent.
ALTER TABLE "docusend_papermaker_core_f03_state_f03"
  ADD CONSTRAINT "vdr_new_rows_require_a_dataroom" CHECK ("dataroomId" IS NOT NULL) NOT VALID;

-- PostgreSQL only delivers NOTIFY at COMMIT. No document, actor, or room
-- identifiers go to the browser. A refresh always re-enters team auth.
CREATE FUNCTION vdr_signal_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('docusend_vdr_v1', json_build_object(
    'team', COALESCE(NEW."teamId", OLD."teamId"),
    'previous', OLD."tierLevel", 'current', NEW."tierLevel")::text);
  RETURN NULL;
END $$;
CREATE TRIGGER vdr_room_changed AFTER INSERT OR UPDATE OR DELETE ON "docusend_papermaker_core_f03_state_f03"
FOR EACH ROW EXECUTE FUNCTION vdr_signal_change();
COMMIT;
