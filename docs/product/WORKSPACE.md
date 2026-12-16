# Workspace

The workspace is the authenticated home for documents, canvas work, and Moe-assisted work. It should be a focused place to move from material and intent to a reviewable deliverable.

## Product direction: default view

The intended default opens **Moe beside an active document**. The surfaces are:

- **Moe** for conversation, guidance, and deep-run results.
- **Document panel** for the active readable or editable document.
- **Canvas** for visual work.

When Moe is open, show either the document panel or canvas, **never both**. When Moe is closed, document and canvas may appear together. This is a focus rule, not just a layout preference.

## Layout and focus contract

1. The active document is identifiable whenever its panel is shown.
2. Opening Moe preserves the current working surface: document or canvas.
3. Switching document/canvas while Moe is open replaces the non-Moe surface; it does not reveal a third panel.
4. Closing Moe may reveal document and canvas together where space and user layout allow.
5. Layout changes do not silently discard unsaved work, selection, or active-document identity.
6. Narrow screens may use a single-surface or stacked layout, but retain explicit focus and navigation.

## Context and scope

The workspace is Moe's context boundary. Moe should say whether it is using the active document, active canvas, selected content, or material elsewhere in the workspace. A workspace-wide query must not appear to search outside its stated scope.

## New-document panel

### Product direction

When no document is open, the document panel offers three ways in:

- **Ask Moe**: shortcuts such as "Create a new presentation", "Research a topic" or "Extract information from a
  document". Each one opens a Moe thread with the prompt ready.
- **Start from scratch**: a blank PowerPoint, Excel, Word or simple.doc, or an upload.
- **Start with a template**: the firm's saved templates, plus a way to add one.

## simple.data

simple.data is a self-contained search over public economic indicators, with results shown in its own panel. It is
deliberately separate from the Moe pathway.

## Released behaviour

The current workspace can show Moe, canvas, and document panels together. That is an implementation baseline, not the final contract.

## Open decisions

- Exact narrow-window and mobile arrangement.
- Which layout preferences persist per user or workspace.
- How stale, unavailable, or still-indexing material is signalled without interruption.
