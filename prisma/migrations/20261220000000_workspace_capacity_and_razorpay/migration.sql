-- Keep these defaults in sync with ee/limits/constants.ts. JSON null means
-- unlimited, an omitted resource inherits the tier, and zero disables it.
CREATE FUNCTION workspace_capacity(plan_name text, overrides jsonb, resource text)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  tier text := split_part(plan_name, '+', 1);
  defaults jsonb;
  capacity bigint;
BEGIN
  defaults := CASE tier
    WHEN 'pro' THEN '{"documents":300,"users":1,"domains":0,"datarooms":0}'::jsonb
    WHEN 'business' THEN '{"users":3,"domains":5,"datarooms":100}'::jsonb
    WHEN 'agency' THEN '{"users":3,"domains":5,"datarooms":100}'::jsonb
    WHEN 'datarooms' THEN '{"users":3,"domains":10,"datarooms":100}'::jsonb
    WHEN 'datarooms-plus' THEN '{"users":5,"domains":1000,"datarooms":1000}'::jsonb
    WHEN 'datarooms-premium' THEN '{"users":10,"domains":1000,"datarooms":1000}'::jsonb
    WHEN 'datarooms-unlimited' THEN '{}'::jsonb
    ELSE '{"documents":50,"links":50,"users":1,"domains":0,"datarooms":0}'::jsonb
  END;
  IF overrides->resource = 'null'::jsonb THEN RETURN NULL; END IF;
  IF overrides->>resource ~ '^[0-9]{1,15}$' THEN
    capacity := (overrides->>resource)::bigint;
  ELSE
    capacity := (defaults->>resource)::bigint;
  END IF;
  IF tier IN ('free', 'pro') AND 'drtrial' = ANY(string_to_array(plan_name,'+')) THEN
    IF resource = 'datarooms' THEN RETURN greatest(1, capacity); END IF;
    IF resource = 'users' THEN RETURN greatest(3, capacity); END IF;
  END IF;
  RETURN capacity;
END;
$$;

-- After the FK checks, serialize capacity checks within the destination
-- team. NO KEY UPDATE is compatible with the FK's KEY SHARE lock. Count in
-- a separate statement so the next writer sees the preceding commit.
CREATE FUNCTION enforce_workspace_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resource text := TG_ARGV[0];
  capacity bigint;
  used bigint;
BEGIN
  IF NEW."teamId" IS NULL THEN RETURN NEW; END IF;
  IF resource = 'links' THEN
    IF NEW."deletedAt" IS NOT NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD."teamId" = NEW."teamId" AND OLD."deletedAt" IS NULL THEN RETURN NEW; END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD."teamId" = NEW."teamId" THEN
    IF resource <> 'users' OR TG_TABLE_NAME <> 'Invitation' THEN RETURN NEW; END IF;
    IF OLD.expires > now() OR NEW.expires <= now() THEN RETURN NEW; END IF;
  END IF;

  SELECT workspace_capacity(plan, limits, resource) INTO capacity
    FROM "Team" WHERE id = NEW."teamId" FOR NO KEY UPDATE;
  IF capacity IS NULL THEN RETURN NEW; END IF;
  CASE resource
    WHEN 'links' THEN SELECT count(*) INTO used FROM "Link" WHERE "teamId" = NEW."teamId" AND "deletedAt" IS NULL;
    WHEN 'documents' THEN SELECT count(*) INTO used FROM "Document" WHERE "teamId" = NEW."teamId";
    WHEN 'domains' THEN SELECT count(*) INTO used FROM "Domain" WHERE "teamId" = NEW."teamId";
    WHEN 'datarooms' THEN SELECT count(*) INTO used FROM "Dataroom" WHERE "teamId" = NEW."teamId";
    WHEN 'users' THEN
      -- Accepting an invitation converts an existing reservation into a seat.
      SELECT (SELECT count(*) FROM "UserTeam" WHERE "teamId" = NEW."teamId") +
        (SELECT count(*) FROM "Invitation" i WHERE i."teamId" = NEW."teamId" AND i.expires > now()
         AND NOT EXISTS (SELECT 1 FROM "UserTeam" ut JOIN "User" u ON u.id = ut."userId"
           WHERE ut."teamId" = i."teamId" AND lower(u.email) = lower(i.email))) INTO used;
  END CASE;
  IF used > capacity THEN
    RAISE EXCEPTION 'WORKSPACE_LIMIT:%', resource;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER document_capacity AFTER INSERT OR UPDATE OF "teamId" ON "Document"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('documents');
CREATE TRIGGER link_capacity AFTER INSERT OR UPDATE OF "teamId", "deletedAt" ON "Link"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('links');
CREATE TRIGGER room_capacity AFTER INSERT OR UPDATE OF "teamId" ON "Dataroom"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('datarooms');
CREATE TRIGGER domain_capacity AFTER INSERT OR UPDATE OF "teamId" ON "Domain"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('domains');
CREATE TRIGGER seat_capacity AFTER INSERT OR UPDATE OF "teamId" ON "UserTeam"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('users');
CREATE TRIGGER invitation_capacity AFTER INSERT OR UPDATE OF "teamId", expires ON "Invitation"
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_capacity('users');

CREATE TABLE "RazorpaySubscription" (
  "teamId" TEXT PRIMARY KEY REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "subscriptionId" TEXT NOT NULL UNIQUE,
  "planId" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "checkoutUrl" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "cancelAtEnd" BOOLEAN NOT NULL DEFAULT false,
  "paidThrough" TIMESTAMP(3),
  "refundedThrough" TIMESTAMP(3)
);
