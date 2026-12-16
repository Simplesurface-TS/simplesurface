"use client";

/**
 * /admin/landing/content/new — create a new content row.
 *
 * Renders the shared ContentForm (which builds a contract-clean
 * ContentInput, dropping empty optionals) and saves it as a draft.
 * On success we revalidate the public content cache and redirect to the
 * per-row editor so the author can keep iterating / publish. A 409
 * `slug_taken` from the API surfaces inline on the form.
 *
 * No auth gate — the (admin) layout already gates this whole surface on
 * platform-admin status.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ContentForm } from "@/components/marketing/studio/content-form";
import { revalidateMarketingContent } from "@/components/marketing/revalidate-content-action";
import { adminCreateContent, type ContentInput } from "@/lib/marketing-content-admin";

export default function NewContentPage() {
  const router = useRouter();

  const handleSubmit = async (input: ContentInput) => {
    try {
      const row = await adminCreateContent(input);
      await revalidateMarketingContent();
      router.push(`/admin/landing/content/${row.id}`);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      // Re-throw a friendlier message for the 409 slug collision so it
      // renders inline in the form's error slot.
      if (status === 409) {
        throw new Error("That slug is already taken — choose a different one.");
      }
      throw err;
    }
  };

  return (
    <div className="mx-auto max-w-3xl p-6">
      <nav className="mb-4 text-sm text-gray-500">
        <Link href="/admin/landing/content" className="hover:text-gray-900 hover:underline">
          ← Content Studio
        </Link>
      </nav>
      <h1 className="mb-5 text-xl font-semibold text-gray-900">New content</h1>
      <ContentForm submitLabel="Save draft" onSubmit={handleSubmit} />
    </div>
  );
}
