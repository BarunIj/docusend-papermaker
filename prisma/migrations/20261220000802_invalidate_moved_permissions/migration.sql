BEGIN;
-- Moving an attachment can put it under an explicit deny. Revoke compiled
-- permissions atomically before the new location becomes visible to readers.
CREATE FUNCTION invalidate_rebac_projection() RETURNS trigger AS $$
BEGIN
  DELETE FROM "ViewerGroupAccessControls" c
  USING "ViewerGroup" g
  WHERE c."groupId" = g.id AND g."dataroomId" = OLD."dataroomId"
    AND c.id LIKE 'rebac-%';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rebac_folder_move AFTER UPDATE OF "parentId", "dataroomId" OR DELETE ON "DataroomFolder"
  FOR EACH ROW EXECUTE FUNCTION invalidate_rebac_projection();
CREATE TRIGGER rebac_file_move AFTER UPDATE OF "folderId", "dataroomId", "documentId" OR DELETE ON "DataroomDocument"
  FOR EACH ROW EXECUTE FUNCTION invalidate_rebac_projection();
COMMIT;
