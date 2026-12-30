-- Run before the original, immutable table migration. Accept an operator's
-- pre-provisioned types only if their labels and ordering match the model.
DO $$
BEGIN
  IF to_regtype('"VdrTierLevel"') IS NULL THEN
    CREATE TYPE "VdrTierLevel" AS ENUM ('TIER_1', 'TIER_2', 'TIER_3');
  END IF;
  IF to_regtype('"VdrRoomStatus"') IS NULL THEN
    CREATE TYPE "VdrRoomStatus" AS ENUM ('ACTIVE', 'FROZEN', 'ARCHIVED');
  END IF;
  IF enum_range(NULL::"VdrTierLevel")::text <> '{TIER_1,TIER_2,TIER_3}'
    OR enum_range(NULL::"VdrRoomStatus")::text <> '{ACTIVE,FROZEN,ARCHIVED}' THEN
    RAISE EXCEPTION 'Incompatible F03 enum definitions';
  END IF;
END $$;
