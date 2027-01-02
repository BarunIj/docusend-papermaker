# Folder approvals

Use the Folder approvals page in the DocuSend workspace. Administrators and managers can request view-only access for a specific viewer group in an unfrozen room. Review the list of files in that room before voting. There must be two distinct active reviewers other than the requester. A rejection ends the request. A stale snapshot or an expired 24-hour window requires a new request.

## Deployment

1. Back up the database. Reconcile every legacy team_id with Team.id before applying the new foreign key. Retain older requests as history. The new list only displays requests with signed snapshots. Folder and approver IDs are historical references so that deleting a folder or removing a person does not erase a decision.
2. Apply both forward migrations. Confirm the four f59 triggers on documents, versions, room documents and folders. Configure the same dedicated DUAL_CUSTODY_RELEASE_SECRET of at least 16 random characters on every application instance. A key change invalidates pending signatures. Drain the queue or request fresh approvals.
3. Require immutable object keys for each file revision. Overwriting bytes in place outside the application is undetectable. Use a test room with a root folder of 1–50 primary-version files, no subfolders and a restricted group with no existing grants. The picker shows up to 100 folders and groups and 50 recent requests.
4. Have three different authorized users request and approve. Check that the first approval grants nothing. Confirm the folder and every room document have only canView, with the same dualReleaseId. Replace the primary version. All these controls should become explicit denies. Unrelated access remains separate. This flow grants to a group, so manage group membership independently.

## Failure recovery

Each mutation takes a client-generated Idempotency-Key. On interruption the workspace retries the same method, body and key. The receipt, decision and access changes commit together. A changed payload or stale version returns 409. A lost membership returns 403. Refresh and review the new state before issuing a different command. No external provider runs inside the transaction.

To disable the feature, withdraw the affected grants by setting canView and canDownload to false and clearing dualReleaseId only for those releases, then roll back the application. Keep the database columns, records and revocation triggers. Already downloaded files or signed storage links require separate remediation. Before reopening access run the PostgreSQL and production browser suites under tests/workspace/dual-custody-release and compare the approved version with the current room.

## Room tiers

Apply the [room policy](multi-tier-vdr.md) before this feature. A manager can see eligible folders, groups and previous requests only in rooms within their current clearance. A frozen policy allows inspection only. Every decision takes the room lock and checks the current policy. Before granting access, the requester and both approvers must still be eligible. Raising a room from tier 2 to tier 3 after a manager voted prevents that vote from completing the release. Test this transition with two administrators and a manager. Existing public viewer permissions have a separate lifecycle. Revoke those grants explicitly if the intended change also restricts external access.
