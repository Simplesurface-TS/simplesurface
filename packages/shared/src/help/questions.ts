/**
 * The help eval set: how-to questions in an analyst's own words, each with the help page that answers it (docs/DOCS-SYSTEM.md). The
 * retrieval test (retrieve.test.ts) requires every page named here to be among the pages picked for its question, and
 * the API's token measurement (apps/api moe-next/__tests__/help-retrieval.test.ts) renders the index for each.
 *
 * Written to not reuse the pages' headings word for word: "how do I get my deck into PowerPoint" rather than
 * "Downloading a file Moe made". Add a question whenever Moe answered one from the wrong page.
 */
export type HelpQuestion = { ask: string; page: string };

export const HELP_QUESTIONS: readonly HelpQuestion[] = [
  { ask: "What is this app for?", page: "what-simplesurface-is" },
  { ask: "I'm new here, where do I begin?", page: "what-simplesurface-is" },
  { ask: "Walk me through making my first document", page: "your-first-simpledoc" },
  { ask: "How do I stop Moe while he's still working?", page: "asking-moe" },
  { ask: "What does the $$ switch do?", page: "asking-moe" },
  { ask: "What's the difference between Everyday and In-depth?", page: "asking-moe" },
  { ask: "How can I check where a number came from?", page: "sources-and-citations" },
  { ask: "What do the little citation markers mean?", page: "sources-and-citations" },
  { ask: "Can I upload a PDF with my question?", page: "giving-moe-your-files" },
  { ask: "How do I attach a picture to a question?", page: "giving-moe-your-files" },
  { ask: "Where did my old chats go?", page: "past-conversations" },
  { ask: "How do I branch a conversation?", page: "past-conversations" },
  { ask: "Can I delete a chat?", page: "past-conversations" },
  { ask: "How do I edit the simpledoc myself?", page: "the-simpledoc" },
  { ask: "Does the simpledoc keep older versions?", page: "the-simpledoc" },
  {
    ask: "Why didn't my answer go into the report automatically?",
    page: "how-moe-adds-to-the-simpledoc",
  },
  {
    ask: "How do I take something back out of the simpledoc?",
    page: "how-moe-adds-to-the-simpledoc",
  },
  { ask: "Can Moe make me a slide deck?", page: "files-made-from-the-simpledoc" },
  { ask: "How much does a presentation cost to make?", page: "files-made-from-the-simpledoc" },
  {
    ask: "Can you build an Excel spreadsheet from my report?",
    page: "files-made-from-the-simpledoc",
  },
  { ask: "How do I get my deck into PowerPoint?", page: "downloading-and-sharing" },
  { ask: "How do I change the look of my deck?", page: "styles" },
  { ask: "Can I pick a different style for my slides?", page: "styles" },
  { ask: "Where are the other looks?", page: "styles" },
  { ask: "More looks", page: "styles" },
  { ask: "Can my decks use our company template?", page: "your-own-template" },
  { ask: "Can I export the simpledoc to Word?", page: "downloading-and-sharing" },
  { ask: "How do I send someone a read-only link?", page: "downloading-and-sharing" },
  { ask: "How do I rename a workspace?", page: "workspaces" },
  { ask: "Can I archive a project I'm done with?", page: "workspaces" },
  { ask: "How do I move a document to another workspace?", page: "workspaces" },
  { ask: "Where are the sources I saved?", page: "files-and-sources" },
  { ask: "How do I organise the files in the sidebar?", page: "files-and-sources" },
  { ask: "How do I put a table on the board?", page: "the-canvas" },
  { ask: "Can I lock or duplicate a block?", page: "the-canvas" },
  { ask: "What's the keyboard shortcut to open the canvas?", page: "the-canvas" },
  { ask: "Can I edit an XLSX file here?", page: "office-files-and-pdfs" },
  { ask: "How do I pick text out of a PDF?", page: "office-files-and-pdfs" },
  { ask: "How do I invite a colleague?", page: "people-and-roles" },
  { ask: "What can someone with Can view do?", page: "people-and-roles" },
  { ask: "How do I check out the simpledoc so nobody else edits it?", page: "people-and-roles" },
  { ask: "How do I change my password?", page: "your-settings" },
  { ask: "How do I delete my account?", page: "your-settings" },
  { ask: "Where do I find billing?", page: "your-settings" },
  { ask: "How do I top up my balance?", page: "paying-and-what-things-cost" },
  { ask: "How much does one answer cost?", page: "paying-and-what-things-cost" },
  { ask: "What happens when I run out of money?", page: "paying-and-what-things-cost" },
];

/** Research questions, not about the product: what the index shows for them is measured, not required. */
export const RESEARCH_QUESTIONS: readonly string[] = [
  "What was Tesla's revenue in 2024?",
  "Compare the EU and US approaches to AI regulation.",
  "Summarise the attached annual report's risk section.",
  "Which Indian banks grew deposits fastest last year?",
  "Build me a market sizing for electric scooters in Southeast Asia.",
];
