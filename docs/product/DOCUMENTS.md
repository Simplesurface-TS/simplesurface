# Documents

Documents are where an analyst reads, drafts, reviews and prepares work for publication. Simplesurface supports
familiar business deliverables without taking authorship away from the person responsible for them.

## Starting a document

### Released behaviour

An analyst can create a blank Word document, presentation, spreadsheet or simple.doc, or upload a file.

### Product direction

The new-document panel gathers these in one place: Ask Moe shortcuts, start from scratch (PowerPoint, Excel, Word,
simple.doc, upload) and start with a template.

## Reading

Moe reads documents in the workspace to summarise, analyse, explain or review them. The analyst can see whether an
answer uses the open document, a selection or wider workspace material. Reading a format does not mean Moe can edit it.

## Creating

A request to create a report, document or presentation runs research first, then creates and publishes a
**simple.doc**, then builds the requested document from it. The simple.doc is a real document in the workspace that
the analyst can open and edit, and it stays the source of the deliverable. Excel may skip this step.

Presentations come from the deck engine: first on Simplesurface's own designs, then on the firm's own templates.

## Reviewing and editing

### Released behaviour

For PowerPoint decks, Moe reviews slide by slide and leaves findings as native slide comments by "Moe". The analyst
replies in the thread: "go ahead" and Moe edits the slide in place and resolves the comment; a question and Moe answers
it.

### Product direction

- Moe edits documents **in place**, like a colleague would.
- **Any past state can be recovered.** Every document keeps a version for each editing session and a restore point
  before each Moe run, for 10 days and up to 15 versions, restorable from the UI. Undoing Moe's changes works like
  undoing your own.
- simple.docs are edited natively by Moe; Moe only changes a document when the analyst asks it to.

## Templates

Templates hold a firm's reusable look and structure.

### Product direction

An analyst supplies a deck, and Moe creates a template from it that captures its intent: the look and the structure,
not every hand-made quirk. Templates are saved in Templates, started from the landing page, and used from chat.

### Released behaviour

Templates can be created, edited and deleted, and a workspace can be started from a template.

## simple.doc

simple.doc is Simplesurface's native editable format and the drafting surface for structured work. A simple.doc can
later be turned into a blog post; that transformation is not yet specified.

## Open decisions

- The first public support matrix: which formats support reading, native editing, comments, creation and export.
