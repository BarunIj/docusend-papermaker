"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  REBAC_PERMISSION_BITS,
  REBAC_POLICY_STATUSES,
  REBAC_RELATIONS,
  REBAC_RESOURCE_TYPES,
  RELATION_DEFAULT_PERMISSION_MASK,
  type GranularRebacPolicyRecord,
  type RebacEvaluationResult,
  type RebacPermissionName,
  type RebacPolicyStatus,
  type RebacRelation,
  type RebacResourceType,
} from "@/lib/granular-rebac/types";

const API_ENDPOINT = "/api/v2/docusend_papermaker/granular-rebac";

const PERMISSION_ENTRIES = Object.entries(REBAC_PERMISSION_BITS) as [
  RebacPermissionName,
  number,
][];

export interface GranularRebacPanelProps {
  teamId: string;
}

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `rebac-${crypto.randomUUID()}`;
  }
  return `rebac-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function decodeMaskLabels(mask: number): RebacPermissionName[] {
  return PERMISSION_ENTRIES.filter(([, bit]) => (mask & bit) === bit).map(
    ([name]) => name,
  );
}

export function GranularRebacPanel({ teamId }: GranularRebacPanelProps) {
  const [policies, setPolicies] = useState<GranularRebacPolicyRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Filter state
  const [filterResourceType, setFilterResourceType] = useState<string>("");
  const [filterStatus, setFilterStatus] = useState<string>("");

  // Create form state
  const [resourceType, setResourceType] = useState<RebacResourceType>("FILE");
  const [resourceId, setResourceId] = useState<string>("");
  const [principalId, setPrincipalId] = useState<string>("");
  const [relation, setRelation] = useState<RebacRelation>("VIEWER");
  const [permissionMask, setPermissionMask] = useState<number>(
    RELATION_DEFAULT_PERMISSION_MASK.VIEWER,
  );
  const [parentFolderId, setParentFolderId] = useState<string>("");
  const [inheritFromParent, setInheritFromParent] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>("");

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRelation, setEditRelation] = useState<RebacRelation>("VIEWER");
  const [editPermissionMask, setEditPermissionMask] = useState<number>(0);
  const [editStatus, setEditStatus] = useState<RebacPolicyStatus>("ACTIVE");

  // Evaluation state
  const [evalPrincipalId, setEvalPrincipalId] = useState<string>("");
  const [evalResourceType, setEvalResourceType] =
    useState<RebacResourceType>("FILE");
  const [evalResourceId, setEvalResourceId] = useState<string>("");
  const [evalParentFolderId, setEvalParentFolderId] = useState<string>("");
  const [evaluationResult, setEvaluationResult] =
    useState<RebacEvaluationResult | null>(null);

  const loadPolicies = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId });
      if (filterResourceType) params.set("resourceType", filterResourceType);
      if (filterStatus) params.set("status", filterStatus);

      const res = await fetch(`${API_ENDPOINT}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message || `Failed to load policies (${res.status})`,
        );
      }
      setPolicies(Array.isArray(data.policies) ? data.policies : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load policies.");
    } finally {
      setLoading(false);
    }
  }, [teamId, filterResourceType, filterStatus]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  const handleRelationChange = (nextRelation: RebacRelation) => {
    setRelation(nextRelation);
    setPermissionMask(RELATION_DEFAULT_PERMISSION_MASK[nextRelation]);
  };

  const toggleCreateBit = (bit: number) => {
    setPermissionMask((prev) => prev ^ bit);
  };

  const toggleEditBit = (bit: number) => {
    setEditPermissionMask((prev) => prev ^ bit);
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resourceId.trim() || !principalId.trim()) {
      setError("Resource ID and Principal ID are required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setStatusMessage(null);
    try {
      const payloadJson: Record<string, unknown> = {
        inheritFromParent,
      };
      if (parentFolderId.trim()) {
        payloadJson.parentFolderId = parentFolderId.trim();
      }
      if (notes.trim()) {
        payloadJson.notes = notes.trim();
      }

      const res = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: generateIdempotencyKey(),
          resourceType,
          resourceId: resourceId.trim(),
          principalId: principalId.trim(),
          relation,
          permissionMask,
          status: "ACTIVE",
          payloadJson,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message || `Failed to create policy (${res.status})`,
        );
      }
      setResourceId("");
      setPrincipalId("");
      setParentFolderId("");
      setNotes("");
      setStatusMessage(
        `Policy ${data.policy?.id ?? ""} created (v${data.policy?.version ?? 1}).`,
      );
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create policy.");
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (policy: GranularRebacPolicyRecord) => {
    setEditingId(policy.id);
    setEditRelation(policy.relation);
    setEditPermissionMask(policy.permissionMask);
    setEditStatus(policy.status);
    setError(null);
    setStatusMessage(null);
  };

  const handleUpdate = async (policy: GranularRebacPolicyRecord) => {
    setSubmitting(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: policy.id,
          expectedVersion: policy.version,
          relation: editRelation,
          permissionMask: editPermissionMask,
          status: editStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message || `Failed to update policy (${res.status})`,
        );
      }
      setEditingId(null);
      setStatusMessage(
        `Policy ${policy.id} updated to v${data.policy?.version ?? policy.version + 1}.`,
      );
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update policy.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (policy: GranularRebacPolicyRecord) => {
    setSubmitting(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: policy.id,
          expectedVersion: policy.version,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message || `Failed to delete policy (${res.status})`,
        );
      }
      if (editingId === policy.id) {
        setEditingId(null);
      }
      setStatusMessage(`Policy ${policy.id} deleted.`);
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete policy.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEvaluate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!evalPrincipalId.trim() || !evalResourceId.trim()) {
      setError("Principal ID and Resource ID are required to evaluate access.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        teamId,
        evaluate: "true",
        principalId: evalPrincipalId.trim(),
        resourceType: evalResourceType,
        resourceId: evalResourceId.trim(),
      });
      if (evalParentFolderId.trim()) {
        params.set("parentFolderId", evalParentFolderId.trim());
      }
      const res = await fetch(`${API_ENDPOINT}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message || `Failed to evaluate permissions (${res.status})`,
        );
      }
      setEvaluationResult(data.evaluation ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to evaluate permissions.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-6 rounded-lg border border-neutral-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            Granular Folder &amp; File ReBAC (R22)
          </h2>
          <p className="text-sm text-neutral-600">
            Manage folder-to-file permission bitmask policies for team{" "}
            <code className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs">
              {teamId}
            </code>
            .
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPolicies()}
          disabled={loading}
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {statusMessage}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="space-y-4 rounded-md border border-neutral-200 bg-neutral-50 p-4"
      >
        <h3 className="text-sm font-semibold text-neutral-900">
          Create ReBAC Policy
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Resource Type
            <select
              value={resourceType}
              onChange={(e) =>
                setResourceType(e.target.value as RebacResourceType)
              }
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            >
              {REBAC_RESOURCE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Resource ID
            <input
              type="text"
              value={resourceId}
              onChange={(e) => setResourceId(e.target.value)}
              placeholder="folder_123 or file_456"
              required
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Principal ID
            <input
              type="text"
              value={principalId}
              onChange={(e) => setPrincipalId(e.target.value)}
              placeholder="user_abc or group_xyz"
              required
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Relation
            <select
              value={relation}
              onChange={(e) =>
                handleRelationChange(e.target.value as RebacRelation)
              }
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            >
              {REBAC_RELATIONS.map((rel) => (
                <option key={rel} value={rel}>
                  {rel}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Parent Folder ID (optional, for FILE inheritance)
            <input
              type="text"
              value={parentFolderId}
              onChange={(e) => setParentFolderId(e.target.value)}
              placeholder="folder_parent_01"
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-neutral-700">
            Notes (optional)
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Policy rationale"
              className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900"
            />
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-xs font-medium text-neutral-700">
            <input
              type="checkbox"
              checked={inheritFromParent}
              onChange={(e) => setInheritFromParent(e.target.checked)}
            />
            Inherit permissions from parent folder
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-neutral-700">
            R22 Permission Bitmask (mask: {permissionMask})
          </legend>
          <div className="flex flex-wrap gap-3">
            {PERMISSION_ENTRIES.map(([name, bit]) => (
              <label
                key={name}
                className="flex items-center gap-1.5 text-xs text-neutral-800"
              >
                <input
                  type="checkbox"
                  checked={(permissionMask & bit) === bit}
                  onChange={() => toggleCreateBit(bit)}
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Create Policy"}
        </button>
      </form>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-neutral-900">
            Active &amp; Historical Policies ({policies.length})
          </h3>
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by resource type"
              value={filterResourceType}
              onChange={(e) => setFilterResourceType(e.target.value)}
              className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">All Resource Types</option>
              {REBAC_RESOURCE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs"
            >
              <option value="">All Statuses</option>
              {REBAC_POLICY_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading && policies.length === 0 ? (
          <p className="text-sm text-neutral-500">Loading ReBAC policies...</p>
        ) : policies.length === 0 ? (
          <p className="rounded border border-dashed border-neutral-300 p-4 text-sm text-neutral-500">
            No granular ReBAC policies found for this filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-neutral-200 text-left text-xs">
              <thead className="bg-neutral-50 text-neutral-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Resource</th>
                  <th className="px-3 py-2 font-medium">Principal</th>
                  <th className="px-3 py-2 font-medium">Relation</th>
                  <th className="px-3 py-2 font-medium">Permissions</th>
                  <th className="px-3 py-2 font-medium">Status / Ver</th>
                  <th className="px-3 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {policies.map((policy) => {
                  const isEditing = editingId === policy.id;
                  return (
                    <tr key={policy.id} className="align-top">
                      <td className="px-3 py-2 font-mono">
                        <div>
                          {policy.resourceType}:{policy.resourceId}
                        </div>
                        {policy.payloadJson?.parentFolderId && (
                          <div className="text-[11px] text-neutral-500">
                            parent: {policy.payloadJson.parentFolderId}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {policy.principalId}
                      </td>
                      <td className="px-3 py-2">
                        {isEditing ? (
                          <select
                            value={editRelation}
                            onChange={(e) =>
                              setEditRelation(e.target.value as RebacRelation)
                            }
                            className="rounded border border-neutral-300 px-1.5 py-1 text-xs"
                          >
                            {REBAC_RELATIONS.map((rel) => (
                              <option key={rel} value={rel}>
                                {rel}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="font-medium">{policy.relation}</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {isEditing ? (
                          <div className="flex flex-wrap gap-2">
                            {PERMISSION_ENTRIES.map(([name, bit]) => (
                              <label
                                key={name}
                                className="flex items-center gap-1"
                              >
                                <input
                                  type="checkbox"
                                  checked={(editPermissionMask & bit) === bit}
                                  onChange={() => toggleEditBit(bit)}
                                />
                                {name}
                              </label>
                            ))}
                          </div>
                        ) : (
                          <div>
                            <span className="font-mono text-neutral-700">
                              mask={policy.permissionMask}
                            </span>
                            <div className="text-[11px] text-neutral-500">
                              {decodeMaskLabels(policy.permissionMask).join(
                                ", ",
                              ) || "NONE"}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {isEditing ? (
                          <select
                            value={editStatus}
                            onChange={(e) =>
                              setEditStatus(e.target.value as RebacPolicyStatus)
                            }
                            className="rounded border border-neutral-300 px-1.5 py-1 text-xs"
                          >
                            {REBAC_POLICY_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span>
                            {policy.status} (v{policy.version})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => void handleUpdate(policy)}
                                className="rounded bg-neutral-900 px-2 py-1 text-white"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="rounded border border-neutral-300 px-2 py-1"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => startEdit(policy)}
                                className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-50"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => void handleDelete(policy)}
                                className="rounded border border-red-300 px-2 py-1 text-red-700 hover:bg-red-50"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <form
        onSubmit={handleEvaluate}
        className="space-y-3 rounded-md border border-neutral-200 bg-neutral-50 p-4"
      >
        <h3 className="text-sm font-semibold text-neutral-900">
          Evaluate Effective R22 Access (with Folder Inheritance)
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <input
            type="text"
            value={evalPrincipalId}
            onChange={(e) => setEvalPrincipalId(e.target.value)}
            placeholder="Principal ID"
            className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          />
          <select
            value={evalResourceType}
            onChange={(e) =>
              setEvalResourceType(e.target.value as RebacResourceType)
            }
            className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          >
            {REBAC_RESOURCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={evalResourceId}
            onChange={(e) => setEvalResourceId(e.target.value)}
            placeholder="Resource ID"
            className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          />
          <input
            type="text"
            value={evalParentFolderId}
            onChange={(e) => setEvalParentFolderId(e.target.value)}
            placeholder="Parent Folder ID (optional)"
            className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md border border-neutral-900 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100"
        >
          Evaluate Effective Mask
        </button>

        {evaluationResult && (
          <div className="rounded border border-neutral-200 bg-white p-3 text-xs text-neutral-800">
            <div>
              <strong>Allowed:</strong>{" "}
              {evaluationResult.allowed ? "YES" : "NO"} |{" "}
              <strong>Effective Mask:</strong> {evaluationResult.effectiveMask}
            </div>
            <div>
              <strong>Granted:</strong>{" "}
              {evaluationResult.grantedPermissions.join(", ") || "NONE"}
            </div>
            <div>
              <strong>Inherited From Policies:</strong>{" "}
              {evaluationResult.inheritedFromPolicyIds.join(", ") || "None"}
            </div>
          </div>
        )}
      </form>
    </section>
  );
}

export default GranularRebacPanel;
