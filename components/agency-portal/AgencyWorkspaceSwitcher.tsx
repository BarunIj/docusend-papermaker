"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface AgencyClientWorkspaceView {
  id: string;
  agencyTeamId: string;
  clientName: string;
  slug: string;
  brandColor: string | null;
  customLogoUrl: string | null;
  active: boolean;
  version: number;
}

export interface AgencyWorkspaceSwitcherProps {
  teamId: string;
  selectedSlug?: string | null;
  initialWorkspaces?: AgencyClientWorkspaceView[];
  onSelectWorkspace?: (workspace: AgencyClientWorkspaceView) => void;
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export function AgencyWorkspaceSwitcher({
  teamId,
  selectedSlug,
  initialWorkspaces,
  onSelectWorkspace,
}: AgencyWorkspaceSwitcherProps): React.ReactElement {
  const [workspaces, setWorkspaces] = useState<AgencyClientWorkspaceView[]>(
    initialWorkspaces ?? [],
  );
  const [loading, setLoading] = useState<boolean>(
    initialWorkspaces === undefined,
  );
  const [creating, setCreating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(
    selectedSlug ?? null,
  );

  const [clientName, setClientName] = useState<string>("");
  const [slug, setSlug] = useState<string>("");

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/agency-portal/workspaces`,
        {
          method: "GET",
          headers: { accept: "application/json" },
        },
      );
      const data = (await response.json()) as {
        workspaces?: AgencyClientWorkspaceView[];
      } & ApiErrorPayload;

      if (!response.ok) {
        throw new Error(
          data.error?.message || "Failed to load client workspaces.",
        );
      }

      setWorkspaces(Array.isArray(data.workspaces) ? data.workspaces : []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to load client workspaces.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (initialWorkspaces === undefined) {
      void loadWorkspaces();
    }
  }, [initialWorkspaces, loadWorkspaces]);

  useEffect(() => {
    if (selectedSlug !== undefined) {
      setActiveSlug(selectedSlug);
    }
  }, [selectedSlug]);

  const handleSelect = (workspace: AgencyClientWorkspaceView): void => {
    setActiveSlug(workspace.slug);
    if (onSelectWorkspace) {
      onSelectWorkspace(workspace);
    }
  };

  const handleCreateWorkspace = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    setCreating(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/agency-portal/workspaces`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            clientName,
            slug,
          }),
        },
      );
      const data = (await response.json()) as {
        workspace?: AgencyClientWorkspaceView;
      } & ApiErrorPayload;

      if (!response.ok || !data.workspace) {
        throw new Error(
          data.error?.message || "Failed to create client workspace.",
        );
      }

      const created = data.workspace;
      setWorkspaces((prev) => prev.concat([created]));
      setClientName("");
      setSlug("");
      setSuccessMessage(`Client workspace "${created.clientName}" created.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to create client workspace.",
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <section
      aria-label="Agency client workspaces"
      className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Client Workspaces
          </h2>
          <p className="text-sm text-gray-600">
            Switch between isolated client portals managed by your agency.
          </p>
        </div>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={() => void loadWorkspaces()}
            className="mt-2 text-xs font-medium underline"
          >
            Retry
          </button>
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800"
        >
          {successMessage}
        </div>
      ) : null}

      {loading ? (
        <p role="status" aria-busy="true" className="text-sm text-gray-600">
          Loading client workspaces...
        </p>
      ) : workspaces.length === 0 ? (
        <div
          role="status"
          className="mb-4 rounded-md border border-dashed border-gray-300 bg-gray-50 p-4 text-sm text-gray-700"
        >
          No client workspaces yet. Create your first client workspace below.
        </div>
      ) : (
        <ul
          role="listbox"
          aria-label="Available client workspaces"
          className="mb-6 divide-y divide-gray-200 rounded-md border border-gray-200"
        >
          {workspaces.map((workspace) => {
            const isSelected = activeSlug === workspace.slug;
            return (
              <li
                key={workspace.id}
                role="option"
                aria-selected={isSelected}
                className="flex items-center justify-between p-3"
              >
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 rounded-full"
                    style={{
                      backgroundColor: workspace.brandColor || "#111827",
                    }}
                  />
                  <div>
                    <p className="text-sm font-medium text-gray-900">
                      {workspace.clientName}
                    </p>
                    <p className="text-xs text-gray-500">/{workspace.slug}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSelect(workspace)}
                  aria-pressed={isSelected}
                  className="rounded-md border border-gray-300 px-3 py-1 text-xs font-medium text-gray-800"
                >
                  {isSelected ? "Active" : "Switch"}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <form
        onSubmit={(e) => void handleCreateWorkspace(e)}
        className="grid grid-cols-1 gap-3 border-t border-gray-200 pt-4 sm:grid-cols-3"
      >
        <div>
          <label
            htmlFor="workspace-client-name"
            className="block text-xs font-medium text-gray-700"
          >
            Client Name
          </label>
          <input
            id="workspace-client-name"
            name="clientName"
            type="text"
            required
            maxLength={120}
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder="Northstar Ventures"
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="workspace-slug"
            className="block text-xs font-medium text-gray-700"
          >
            Workspace Slug
          </label>
          <input
            id="workspace-slug"
            name="slug"
            type="text"
            required
            maxLength={63}
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="northstar-ventures"
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={creating}
            className="w-full rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {creating ? "Creating..." : "Add Workspace"}
          </button>
        </div>
      </form>
    </section>
  );
}

export default AgencyWorkspaceSwitcher;
