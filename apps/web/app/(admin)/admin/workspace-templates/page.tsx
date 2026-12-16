"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import type {
  WorkspaceTemplateCandidate,
  WorkspaceTemplateCandidateListResponse,
  WorkspaceTemplateListResponse,
  WorkspaceTemplateSummary,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";

interface Draft {
  sourceWorkspaceId: string;
  name: string;
  description: string;
  category: string;
  sortOrder: number;
  isActive: boolean;
}

function emptyDraft(): Draft {
  return {
    sourceWorkspaceId: "",
    name: "",
    description: "",
    category: "",
    sortOrder: 0,
    isActive: true,
  };
}

export default function AdminWorkspaceTemplatesPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [templates, setTemplates] = useState<WorkspaceTemplateSummary[]>([]);
  const [candidates, setCandidates] = useState<WorkspaceTemplateCandidate[]>([]);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [candidateQuery, setCandidateQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [templateResp, candidateResp] = await Promise.all([
        apiFetch<WorkspaceTemplateListResponse>("/admin/workspace-templates"),
        apiFetch<WorkspaceTemplateCandidateListResponse>(
          `/admin/workspace-template-candidates${candidateQuery ? `?q=${encodeURIComponent(candidateQuery)}` : ""}`
        ),
      ]);
      setTemplates(templateResp.templates);
      setCandidates(candidateResp.workspaces);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workspace templates");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clerkLoaded, isSignedIn]);

  async function publish() {
    if (!draft.sourceWorkspaceId || !draft.name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch("/admin/workspace-templates", {
        method: "POST",
        body: JSON.stringify({
          sourceWorkspaceId: draft.sourceWorkspaceId,
          name: draft.name.trim(),
          description: draft.description.trim() || null,
          category: draft.category.trim() || null,
          sortOrder: draft.sortOrder,
          isActive: draft.isActive,
        }),
      });
      setDraft(emptyDraft());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to publish template");
    } finally {
      setSaving(false);
    }
  }

  async function patchTemplate(id: string, body: Record<string, unknown>) {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/admin/workspace-templates/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update template");
    } finally {
      setSaving(false);
    }
  }

  async function unpublish(id: string) {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/admin/workspace-templates/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unpublish template");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="p-6">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Workspace templates</h1>
          <p className="mt-1 max-w-3xl text-sm text-gray-500">
            Publish curated source workspaces to the app front door. Instantiation deep-copies
            documents, canvas artifacts, and Moe chat history for the user.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="rounded border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Open front door
        </Link>
      </div>

      {error ? (
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
        <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Published templates</h2>
          </div>
          {loading ? (
            <div className="p-6 text-sm text-gray-500">Loading...</div>
          ) : templates.length === 0 ? (
            <div className="p-6 text-sm text-gray-500">No templates published yet.</div>
          ) : (
            <div className="divide-y divide-gray-100">
              {templates.map((template) => (
                <TemplateRow
                  key={template.id}
                  template={template}
                  saving={saving}
                  onPatch={(body) => void patchTemplate(template.id, body)}
                  onUnpublish={() => void unpublish(template.id)}
                />
              ))}
            </div>
          )}
        </section>

        <aside className="space-y-4">
          <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-gray-900">Publish workspace</h2>
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="text-xs font-medium text-gray-500">Template name</span>
                <input
                  value={draft.name}
                  onChange={(event) => setDraft((next) => ({ ...next, name: event.target.value }))}
                  className="mt-1 w-full rounded border border-gray-200 px-3 py-2 text-sm"
                  placeholder="Market sizing workspace"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-gray-500">Description</span>
                <textarea
                  value={draft.description}
                  onChange={(event) =>
                    setDraft((next) => ({ ...next, description: event.target.value }))
                  }
                  className="mt-1 min-h-20 w-full rounded border border-gray-200 px-3 py-2 text-sm"
                  placeholder="What this template helps users do"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-xs font-medium text-gray-500">Category</span>
                  <input
                    value={draft.category}
                    onChange={(event) =>
                      setDraft((next) => ({ ...next, category: event.target.value }))
                    }
                    className="mt-1 w-full rounded border border-gray-200 px-3 py-2 text-sm"
                    placeholder="Research"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-gray-500">Sort</span>
                  <input
                    type="number"
                    value={draft.sortOrder}
                    onChange={(event) =>
                      setDraft((next) => ({ ...next, sortOrder: Number(event.target.value) || 0 }))
                    }
                    className="mt-1 w-full rounded border border-gray-200 px-3 py-2 text-sm"
                  />
                </label>
              </div>
              <button
                type="button"
                disabled={saving || !draft.sourceWorkspaceId || !draft.name.trim()}
                onClick={() => void publish()}
                className="w-full rounded bg-red-700 px-3 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Publish template"}
              </button>
            </div>
          </section>

          <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 p-4">
              <h2 className="text-sm font-semibold text-gray-900">Candidate workspaces</h2>
              <form
                className="mt-3 flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void load();
                }}
              >
                <input
                  value={candidateQuery}
                  onChange={(event) => setCandidateQuery(event.target.value)}
                  className="min-w-0 flex-1 rounded border border-gray-200 px-3 py-2 text-sm"
                  placeholder="Search"
                />
                <button
                  type="submit"
                  className="rounded border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700"
                >
                  Find
                </button>
              </form>
            </div>
            <div className="max-h-[520px] divide-y divide-gray-100 overflow-y-auto">
              {candidates.map((workspace) => (
                <button
                  key={workspace.id}
                  type="button"
                  onClick={() =>
                    setDraft((next) => ({
                      ...next,
                      sourceWorkspaceId: workspace.id,
                      name: next.name || workspace.name,
                    }))
                  }
                  className={`w-full px-4 py-3 text-left hover:bg-gray-50 ${
                    draft.sourceWorkspaceId === workspace.id ? "bg-red-50" : ""
                  }`}
                >
                  <div className="text-sm font-medium text-gray-900">{workspace.name}</div>
                  <div className="mt-1 text-xs text-gray-500">
                    {workspace.documentCount} docs - {workspace.chatCount} chats
                    {workspace.existingTemplateId ? " - already published" : ""}
                  </div>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function TemplateRow({
  template,
  saving,
  onPatch,
  onUnpublish,
}: {
  template: WorkspaceTemplateSummary;
  saving: boolean;
  onPatch: (body: Record<string, unknown>) => void;
  onUnpublish: () => void;
}) {
  const [name, setName] = useState(template.name);
  const [category, setCategory] = useState(template.category ?? "");
  const [description, setDescription] = useState(template.description ?? "");
  const [sortOrder, setSortOrder] = useState(template.sortOrder);

  useEffect(() => {
    setName(template.name);
    setCategory(template.category ?? "");
    setDescription(template.description ?? "");
    setSortOrder(template.sortOrder);
  }, [template]);

  return (
    <div className="p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_160px_90px]">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="rounded border border-gray-200 px-3 py-2 text-sm font-medium"
            />
            <input
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="rounded border border-gray-200 px-3 py-2 text-sm"
              placeholder="Category"
            />
            <input
              type="number"
              value={sortOrder}
              onChange={(event) => setSortOrder(Number(event.target.value) || 0)}
              className="rounded border border-gray-200 px-3 py-2 text-sm"
            />
          </div>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            className="mt-2 min-h-16 w-full rounded border border-gray-200 px-3 py-2 text-sm"
            placeholder="Description"
          />
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
            <span>Source: {template.sourceWorkspaceName ?? template.sourceWorkspaceId}</span>
            <span>{template.documentCount} docs</span>
            <span>{template.chatCount} chats</span>
            <span>{template.isActive ? "Active" : "Inactive"}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/workspace/${template.sourceWorkspaceId}`}
            className="rounded border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Open source
          </Link>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              onPatch({
                name: name.trim(),
                category: category.trim() || null,
                description: description.trim() || null,
                sortOrder,
              })
            }
            className="rounded border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onPatch({ isActive: !template.isActive })}
            className="rounded border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {template.isActive ? "Pause" : "Activate"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onUnpublish}
            className="rounded border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            Unpublish
          </button>
        </div>
      </div>
    </div>
  );
}
