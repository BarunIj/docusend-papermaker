-- Prisma cannot express append-only constraints. Legacy, unnumbered records
-- are kept separate from the signed ledger. Permit the Team deletion cascade.
CREATE FUNCTION protect_f58_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.sequence IS NOT NULL AND EXISTS (SELECT FROM "Team" WHERE id=OLD.team_id) THEN
      RAISE EXCEPTION 'AUDIT_APPEND_ONLY';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.sequence IS NOT NULL OR NEW.sequence IS NOT NULL THEN
    RAISE EXCEPTION 'AUDIT_APPEND_ONLY';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER f58_history_before_change BEFORE UPDATE OR DELETE ON "docusend_papermaker_hash_chained_audit_f58"
FOR EACH ROW EXECUTE FUNCTION protect_f58_history();
