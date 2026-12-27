# Room access tiers (R35-F03)

Use the workspace's **Room access tiers** link or `/docusend/r35-f03-multi-tier-vdr`. The policy belongs to one existing, unfrozen data room in the selected team. The database enforces both team and parent. A similarly named room is never a match.

## Who can do what

| Active role     | Internal room access, subject to existing grants | Tier console                                                                                      |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| ADMIN           | All three tiers                                  | Assign, edit, change tier, freeze, reopen, archive, compact, inspect compacted changes and remove |
| MANAGER         | TIER_1 and TIER_2                                | Assign and edit within clearance, raise to TIER_2, freeze, reopen and compact accessible rooms    |
| MEMBER          | TIER_1                                           | Read                                                                                              |
| DATAROOM_MEMBER | Assigned TIER_1 rooms only                       | No console access                                                                                 |

Existing permissions still apply to rooms with no tier. A frozen policy permits reads and blocks ordinary edits. Archiving hides the room from normal access. The separate data-room freeze takes precedence. Confirming removal deletes the policy and its revision history, restores ordinary room access and keeps the documents. Use archive when history must survive.

These rules govern internal room access. Public viewer links and independent document grants keep their own policies. Review those grants separately before restricting a room. Integrations such as #28, #31 and #76 must intersect their own grants with the current room decision. Do not depend on a filtered menu for authorization.

## Request and recovery contract

Use `/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr?teamId=<team>` with a workspace session or authorized token. Send JSON and a fresh `Idempotency-Key` of 8–128 identifier characters per mutation. Use `schemaVersion: 1`. Omission implies v1. Responses are uncached. Event type is `com.signet.r35.multi_tier_virtual_data_rooms_vdr.v1`.

1. GET lists visible policies and eligible rooms. POST `{"schemaVersion":1,"dataroomId":"existing-id","tierLevel":"TIER_2"}`. Save the returned policy ID (`target`) and `revision`.
2. GET with `&roomId=<target>&after=0` returns the current snapshot, root folders and newer deltas. On reconnect use the last observed Lamport clock. Always accept the authenticated current snapshot when history has been compacted. A cursor ahead of the server returns 409.
3. Include `roomId` and `expectedVersion` on every subsequent mutation. PATCH changes tier, policy name or status. POST with `"action":"delta","delta":{"note":"Reviewed"}` appends a change. POST with `"action":"compact"` compacts verified history. DELETE removes the policy. Use the last revision as the expected version.
4. If the response is lost, resend the same request with the same key. Changing the operation under an existing key conflicts. On a stale revision refresh and explicitly reapply the intended edit under a new key. A mismatch in a signed row must be investigated before recovery. Never approve a checksum by overwriting it.

One database transaction covers the current policy, delta, workspace receipt and activity. Updates compare versions under the shared workspace lock. The server advances Lamport and actor vector clocks. Readers see either side of a committed compaction. At 128 active changes compact before the next edit. Lists return at most 100 entries, history reads at most 129 recent entries. Request and payload limits are 32 KiB and 16 KiB. The shared budget is 120 requests per team per minute including retries. Honor Retry-After on 429 and 503. Five recorded storage failures within 30 seconds open a shared 15-second cooldown. A storage outage returns `OWN03_PROVIDER_UNAVAILABLE` without serving stale data.

## Rollout and recovery

1. Back up and restore to an isolated PostgreSQL 16 database. Check for duplicate room/clock pairs and mismatched tenant IDs in legacy deltas. Resolve inconsistencies with the data owner before deployment. Plan for the Dataroom index build and foreign-key validation.
2. Set the same private `VDR_AUDIT_HMAC_SECRET` on all replicas and workers (minimum 16 characters). Retain the signing key with the backup. Rotating it requires a verified re-signing plan. Run `npm ci`, `npx prisma generate`, `npx prisma validate` and `npx prisma migrate deploy` twice on the rehearsal database. Check for drift with `npx prisma migrate diff --from-schema-datasource prisma/schema --to-schema-datamodel prisma/schema --exit-code`.
3. Migration 00299 creates or checks the two ordered enum types before the original 00300 SQL. Keep that file and its applied checksum intact. If 00300 previously stopped on missing types (42704), inspect the failed migration and restore or undo partial statements under a backup. Only after confirming the failed attempt left no applied changes use `npx prisma migrate resolve --rolled-back 20261220000300_add_r35_f03_multi_tier_vdr` and redeploy. Never mark a failed migration as applied to skip it.
4. Migration 00301 keeps old unbound rows inaccessible. Inventory rows where `"dataroomId" IS NULL` in `docusend_papermaker_core_f03_state_f03`. Preserve their original snapshots and associated deltas. Verify the owner and exact parent ID independently. Recreate a reviewed policy through the API and replay only approved values. Retain the archived legacy rows separately from live policy history.
5. Roll out current room guards on every web replica before allowing policy creation. Test two teams, assigned roles and a revoked session. For rollback turn off streaming and drain writes. Keep the guards active or block room traffic while restoring the matching application, database backup and signing key. Reverting to unguarded handlers while policies exist would reopen rooms.

## Optional live invalidation

Set `NEXTAUTH_URL` to the public origin and `POSTGRES_PRISMA_URL_NON_POOLING` to a direct PostgreSQL connection. Run `node --import tsx workers/vdr-stream.cjs` with the repository source, tsx, pg and ws available. Supervise the process for restart on connection loss. Proxy WebSocket upgrades for `/_vdr/stream` to loopback port 3103 (or `VDR_STREAM_PORT`) preserving Origin. Check for HTTP 204 on the worker's `/healthz`. Enable `VDR_STREAM_ENABLED=true` on the web servers after this check.

The first binary frame carries a signed session ticket valid for up to 60 seconds. Replay protection is local to one worker. Use a single worker or sticky routing for ticket reuse protection. PostgreSQL delivers notifications after commit. The worker rechecks membership and sends binary ready/refresh signals only. The browser reloads authorized state and renews the ticket. Periodic refresh is available without the worker. Never log tickets or socket bodies.

## Verification to repeat

Use the disposable database and environment in [the workspace guide](workspace-features.md).

```sh
node --import tsx --test --test-concurrency=1 lib/multi-tier-vdr/__tests__/multi-tier-vdr.test.ts tests/workspace/multi-tier-vdr.test.cjs
npm run build
node --import tsx --test tests/workspace/multi-tier-vdr.browser.test.cjs
npm run verify:ci -- origin/prod/foundation-80pr
```

Check that a failed database insert leaves no partial revision or receipt, six simultaneous retries commit once and a forbidden member cannot retrieve the original room, folder, documents, download or export. The browser test exercises keyboard submission, lost response, retry, workspace changes and revocation at 390 and 1280 px. The 50-socket diagnostic measures request-to-signal and delta catch-up on loopback. Repeat against the deployment proxy with realistic clients before claiming the 45 ms and 250 ms production targets.
