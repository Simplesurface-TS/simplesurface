"use client";

/**
 * Content Studio form — shared by the create (`/new`) and edit
 * (`/[id]`) pages so the two surfaces stay field-for-field identical.
 *
 * It owns all authorable fields plus the Tiptap body editor, and emits
 * a clean `ContentInput` on submit. The CRITICAL contract from the
 * write API is enforced HERE: optional string/number fields are OMITTED
 * from the payload when empty, never sent as `null`/`""` (the API zod
 * is `.strict()` + `.optional()` and rejects nulls). `buildContentInput`
 * drops empties.
 *
 * The parent supplies the submit handler (create vs. update) and the
 * submit-button label, and may pass `initial` to hydrate the edit page.
 * Slug auto-suggests a kebab-case form from the title until the author
 * edits the slug themselves, then it's left alone.
 */

import { useCallback, useMemo, useRef, useState } from "react";
import {
  ContentEditor,
  type ContentEditorChange,
} from "@/components/marketing/studio/content-editor";
import { resolveContentImageUrl, type MarketingContentKind } from "@/lib/marketing-content";
import {
  adminUploadContentImage,
  type AdminContentRow,
  type ContentInput,
} from "@/lib/marketing-content-admin";

const KIND_OPTIONS: ReadonlyArray<{ value: MarketingContentKind; label: string }> = [
  { value: "post", label: "Blog post" },
  { value: "doc", label: "Doc" },
  { value: "legal", label: "Legal page" },
  { value: "page", label: "Standalone page" },
];

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Lowercase kebab-case suggestion from a free-text title. */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface ContentFormProps {
  /** Hydrate the form when editing; omit for a fresh create. */
  initial?: AdminContentRow;
  submitLabel: string;
  onSubmit: (input: ContentInput) => Promise<void>;
}

export function ContentForm({ initial, submitLabel, onSubmit }: ContentFormProps) {
  const [kind, setKind] = useState<MarketingContentKind>(initial?.kind ?? "post");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  // Once the author touches the slug (or we hydrate an existing row),
  // stop auto-deriving it from the title.
  const slugTouched = useRef<boolean>(Boolean(initial));
  const [excerpt, setExcerpt] = useState(initial?.excerpt ?? "");
  const [coverImageUrl, setCoverImageUrl] = useState(initial?.coverImageUrl ?? "");
  const [tagsInput, setTagsInput] = useState((initial?.tags ?? []).join(", "));
  const [docGroup, setDocGroup] = useState(initial?.docGroup ?? "");
  const [sortOrder, setSortOrder] = useState<string>(
    initial?.sortOrder != null ? String(initial.sortOrder) : ""
  );
  const [seoTitle, setSeoTitle] = useState(initial?.seoTitle ?? "");
  const [seoDescription, setSeoDescription] = useState(initial?.seoDescription ?? "");

  // The editor reports both shapes on every keystroke; the parent
  // persists whichever it needs. Seed from the saved JSON when editing.
  const initialJson = useMemo(() => initial?.bodyJson ?? null, [initial?.bodyJson]);
  const bodyRef = useRef<ContentEditorChange>({
    json: initial?.bodyJson ?? {},
    html: initial?.bodyHtml ?? "",
  });
  const handleBodyChange = useCallback((change: ContentEditorChange) => {
    bodyRef.current = change;
  }, []);

  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slugValid = SLUG_RE.test(slug);
  const showDocGroup = kind === "doc";
  const showSortOrder = kind === "doc" || kind === "legal" || kind === "page";

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!slugTouched.current) setSlug(slugify(value));
  };

  const handleCoverUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const result = await adminUploadContentImage(file);
      setCoverImageUrl(result.url);
    } catch (err) {
      setError(`Cover upload failed: ${(err as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  /** Build the payload, OMITTING empty optionals per the API contract. */
  const buildContentInput = (): ContentInput => {
    const input: ContentInput = {
      kind,
      slug: slug.trim(),
      title: title.trim(),
      bodyJson: bodyRef.current.json,
      bodyHtml: bodyRef.current.html,
    };
    const excerptTrimmed = excerpt.trim();
    if (excerptTrimmed) input.excerpt = excerptTrimmed;
    if (coverImageUrl) input.coverImageUrl = coverImageUrl;
    const tags = tagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (tags.length > 0) input.tags = tags;
    if (showDocGroup) {
      const dg = docGroup.trim();
      if (dg) input.docGroup = dg;
    }
    if (showSortOrder && sortOrder.trim() !== "") {
      const n = Number(sortOrder);
      if (Number.isFinite(n)) input.sortOrder = n;
    }
    const seoT = seoTitle.trim();
    if (seoT) input.seoTitle = seoT;
    const seoD = seoDescription.trim();
    if (seoD) input.seoDescription = seoD;
    return input;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Title is required.");
      return;
    }
    if (!slugValid) {
      setError("Slug must be lowercase letters, numbers and single hyphens.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(buildContentInput());
    } catch (err) {
      setError((err as Error).message ?? "Save failed");
    } finally {
      setSubmitting(false);
    }
  };

  const coverPreview = resolveContentImageUrl(coverImageUrl || null);

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Kind" htmlFor="content-kind">
          <select
            id="content-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as MarketingContentKind)}
            className={inputClass}
          >
            {KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Slug" htmlFor="content-slug">
          <input
            id="content-slug"
            type="text"
            value={slug}
            onChange={(e) => {
              slugTouched.current = true;
              setSlug(e.target.value);
            }}
            placeholder="my-content-slug"
            className={inputClass}
            aria-invalid={slug !== "" && !slugValid}
          />
          {slug !== "" && !slugValid ? (
            <p className="mt-1 text-xs text-red-600">
              Lowercase letters, numbers and single hyphens only.
            </p>
          ) : null}
        </Field>
      </div>

      <Field label="Title" htmlFor="content-title">
        <input
          id="content-title"
          type="text"
          value={title}
          onChange={(e) => handleTitleChange(e.target.value)}
          placeholder="Content title"
          className={inputClass}
          required
        />
      </Field>

      <Field label="Excerpt" htmlFor="content-excerpt">
        <textarea
          id="content-excerpt"
          value={excerpt}
          onChange={(e) => setExcerpt(e.target.value)}
          placeholder="Short summary shown in lists and previews."
          rows={2}
          className={inputClass}
        />
      </Field>

      <Field label="Cover image" htmlFor="content-cover">
        <input
          id="content-cover"
          type="file"
          accept="image/*"
          onChange={(e) => handleCoverUpload(e.target.files?.[0])}
          disabled={uploading}
          className="block text-sm text-gray-700 file:mr-3 file:rounded file:border-0 file:bg-gray-900 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white hover:file:bg-gray-700"
        />
        {uploading ? <p className="mt-1 text-xs text-gray-500">Uploading…</p> : null}
        {coverPreview ? (
          <div className="mt-2 flex items-center gap-3">
            {/* Admin preview only — external/proxied URL, next/image not
                required here. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverPreview}
              alt="Cover preview"
              className="h-20 w-32 rounded border border-gray-200 object-cover"
            />
            <button
              type="button"
              onClick={() => setCoverImageUrl("")}
              className="text-xs font-medium text-red-700 hover:underline"
            >
              Remove
            </button>
          </div>
        ) : null}
      </Field>

      <Field label="Tags" htmlFor="content-tags">
        <input
          id="content-tags"
          type="text"
          value={tagsInput}
          onChange={(e) => setTagsInput(e.target.value)}
          placeholder="comma, separated, tags"
          className={inputClass}
        />
      </Field>

      {(showDocGroup || showSortOrder) && (
        <div className="grid gap-4 sm:grid-cols-2">
          {showDocGroup && (
            <Field label="Doc group" htmlFor="content-docgroup">
              <input
                id="content-docgroup"
                type="text"
                value={docGroup}
                onChange={(e) => setDocGroup(e.target.value)}
                placeholder="Getting started"
                className={inputClass}
              />
            </Field>
          )}
          {showSortOrder && (
            <Field label="Sort order" htmlFor="content-sortorder">
              <input
                id="content-sortorder"
                type="number"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                placeholder="0"
                className={inputClass}
              />
            </Field>
          )}
        </div>
      )}

      <Field label="Body">
        <ContentEditor
          initialJson={initialJson}
          initialHtml={initial?.bodyHtml}
          onChange={handleBodyChange}
        />
      </Field>

      <fieldset className="space-y-4 rounded-md border border-gray-200 p-4">
        <legend className="px-1 text-sm font-medium text-gray-700">SEO (optional)</legend>
        <Field label="SEO title" htmlFor="content-seotitle">
          <input
            id="content-seotitle"
            type="text"
            value={seoTitle}
            onChange={(e) => setSeoTitle(e.target.value)}
            placeholder="Defaults to the title"
            className={inputClass}
          />
        </Field>
        <Field label="SEO description" htmlFor="content-seodesc">
          <textarea
            id="content-seodesc"
            value={seoDescription}
            onChange={(e) => setSeoDescription(e.target.value)}
            placeholder="Meta description for search engines."
            rows={2}
            className={inputClass}
          />
        </Field>
      </fieldset>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={submitting || uploading}
          className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
        >
          {submitting ? "Saving…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

const inputClass =
  "block w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none";

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-sm font-medium text-gray-700">
        {label}
      </label>
      {children}
    </div>
  );
}
