-- AlterTable
ALTER TABLE "ViewerGroupAccessControls" ADD COLUMN     "dualReleaseId" TEXT;

-- CreateIndex
CREATE INDEX "ViewerGroupAccessControls_dualReleaseId_idx" ON "ViewerGroupAccessControls"("dualReleaseId");

-- Withdraw only the access created by this flow. Leave an explicit deny so
-- removing a child from a folder cannot accidentally enable inherited rights.
CREATE FUNCTION f59_withdraw(changed text[]) RETURNS void LANGUAGE sql AS $$
  UPDATE "ViewerGroupAccessControls"
  SET "canView" = false, "canDownload" = false, "dualReleaseId" = NULL, "updatedAt" = now()
  WHERE "dualReleaseId" IN (
    SELECT "dualReleaseId" FROM "ViewerGroupAccessControls"
    WHERE "dualReleaseId" IS NOT NULL AND "itemId" = ANY(changed)
  )
$$;

CREATE FUNCTION f59_check_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  docs text[];
BEGIN
  IF TG_TABLE_NAME = 'DocumentVersion' THEN
    IF TG_OP <> 'INSERT' AND OLD."isPrimary" THEN
      docs := array_append(docs, OLD."documentId");
    END IF;
    IF TG_OP <> 'DELETE' AND NEW."isPrimary" THEN
      docs := array_append(docs, NEW."documentId");
    END IF;
  ELSIF TG_TABLE_NAME = 'Document' THEN
    docs := ARRAY[OLD.id];
  ELSIF TG_TABLE_NAME = 'DataroomDocument' THEN
    IF TG_OP <> 'INSERT' THEN
      PERFORM f59_withdraw(ARRAY[OLD.id, OLD."folderId"]);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM f59_withdraw(ARRAY[NEW.id, NEW."folderId"]);
    END IF;
  ELSIF TG_TABLE_NAME = 'DataroomFolder' THEN
    IF TG_OP <> 'INSERT' THEN
      PERFORM f59_withdraw(ARRAY[OLD.id, OLD."parentId"]);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM f59_withdraw(ARRAY[NEW."parentId"]);
    END IF;
  END IF;
  IF docs IS NOT NULL THEN
    PERFORM f59_withdraw(ARRAY(SELECT id FROM "DataroomDocument" WHERE "documentId" = ANY(docs)));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER f59_version AFTER INSERT OR UPDATE OR DELETE ON "DocumentVersion" FOR EACH ROW EXECUTE FUNCTION f59_check_review();
CREATE TRIGGER f59_content AFTER UPDATE OF file, name, "teamId" ON "Document" FOR EACH ROW EXECUTE FUNCTION f59_check_review();
CREATE TRIGGER f59_document AFTER INSERT OR UPDATE OF "documentId", "folderId", "dataroomId" OR DELETE ON "DataroomDocument" FOR EACH ROW EXECUTE FUNCTION f59_check_review();
CREATE TRIGGER f59_folder AFTER INSERT OR UPDATE OF "parentId", "dataroomId", name OR DELETE ON "DataroomFolder" FOR EACH ROW EXECUTE FUNCTION f59_check_review();
