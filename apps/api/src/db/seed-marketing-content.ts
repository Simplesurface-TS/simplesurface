import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, isNull, eq, sql } from "drizzle-orm";
import { marketingContent, users } from "./schema.js";

// ---------------------------------------------------------------------------
// HTML bodies — semantic HTML only; allowed tags: p h2 h3 strong em s code
// pre blockquote ul ol li a hr br.  h1 omitted (page title renders its own).
//
// Copy is ported VERBATIM from the landing-mini prototype pages
// (app/blog/introducing-simplesurface, app/docs, app/legal/{terms,privacy}).
// Humanized voice: no em dashes, contractions intact.
//
// Standfirsts / leading copy live on each row's `excerpt`, which the
// (marketing) PageHeader renders as the editorial standfirst; the blog
// post's intro standfirst is the excerpt too, so it is not repeated in
// the body. Pricing's structured cards/FAQ are rendered by the route
// component, so the pricing row carries only the title + standfirst.
// ---------------------------------------------------------------------------

const HTML_POST_INTRODUCING = `<h2>The broken analyst loop</h2>
<p>Analyst work has the same shape everywhere. You research something, write it up, drop it into a deck or a model, and share it. The tools have never matched that shape. You gather in a browser, draft in a doc, paste into a spreadsheet, reformat for the deck, and by the time you share, the sources are gone and the formatting is broken. We built Simplesurface to close that loop.</p>

<h2>One workspace, four surfaces</h2>
<p>The canvas connects everything. Research blocks, document drafts, tables, and Moe threads sit side by side and stay linked. Documents stay real: a .docx is a .docx, not a conversion, so formatting, formulas, and tracked changes all survive. Open it, edit it, download it. Nothing is lost in transit.</p>

<h2>Meet Moe</h2>
<p>Moe is the AI analyst built into every workspace. Ask it to research a market, read a document, pull a table, or write a section. It proposes edits you approve, so nothing lands in your work without your say-so. Every claim is cited, and you can click the source to verify it. Deliberate by design.</p>

<h2>Pay as you go</h2>
<p>Skills are pre-built analytical workflows for things like market sizing, SWOT, and competitive landscape. They run on large language models, and we show the estimated cost in US dollars before a skill starts, so you approve the spend up front. You pay as you go: every new account starts with $2, and you add funds when you need more. There is no plan to pick and no subscription.</p>

<h2>Built for the long view</h2>
<p>We are building from Bengaluru for a global problem. Analyst work happens in every time zone, in every kind of organisation, in the same three file formats. We are taking the long view: calm over rushed, simple over clever, the right answer over the fast one. Early access is open now, and we are starting deliberately, with a tight loop alongside our first users.</p>`;

const HTML_DOC_GETTING_STARTED = `<h2>Creating your workspace</h2>
<p>Choose New workspace, give it a name, and you land on the canvas. A workspace holds your research, files, canvas blocks, Moe chats, and skill results, all for one project in one place.</p>

<h2>The canvas</h2>
<p>Add a block with the + button or by typing a slash. Blocks can be text, tables, notes, or files, and you drag them around to arrange them. To bring AI into any block, click the ø. Moe reads that block and its neighbours and returns the result as a new block, which you can keep, edit, or drop straight into a document.</p>

<h2>Meeting Moe</h2>
<p>Moe is your AI analyst. Ask it to research a topic, read a document, pull a table, or draft a section. It proposes edits and waits for your approval before anything lands. Every claim it makes is cited, so you can click through to the source and check it.</p>

<h2>Opening and editing DOCX, PPTX and XLSX files</h2>
<p>Choose Open file and upload a .docx, .xlsx, or .pptx. It opens in a native editor tab with formatting, formulas, comments, and revision history intact. Edit it as usual, then download it back in its original format. You can keep several tabs open at once and switch between them without losing your place.</p>

<h2>Running a skill</h2>
<p>Open the Library and browse or search for a skill, like Market Sizing or SWOT. You see the estimated cost and the model before you run. Confirm, and the output arrives as a canvas block or a document draft.</p>

<h2>Next steps</h2>
<p>Upload a PDF and have Moe pull a table out of it. If you get stuck, write to joshua@simplesurface.ai.</p>`;

// Terms and Privacy below are a hand-kept mirror of apps/web/lib/legal/{terms,privacy}.ts, the single source the
// /legal pages render (regenerated 22 Oct 2026; LEG1 additions 30 Oct 2026). Change those first, then this copy; the web legal page test fails
// when a paragraph or standfirst here no longer matches the source.
const HTML_LEGAL_TERMS = `<h2>1. Accounts</h2>
<p>Keep your account details accurate and current. You are responsible for activity under your account, and you must be at least 18. Tell us straight away if you think someone has accessed your account without permission.</p>
<p>When you invite someone to a workspace, they see what is shared in it, as our Privacy Policy describes. Invite only people you may share that work with.</p>

<h2>2. Acceptable use</h2>
<p>Use the Service lawfully. Do not try to get around its security or reach other people's data, do not use it to train a competing model without our consent, and do not resell it.</p>

<h2>3. Payment and your balance</h2>
<p>You pay as you go, in US dollars. You add funds to your balance and research is charged against it; the price of bigger jobs is shown before they run. A new account starts with a small balance at no charge. There are no subscriptions or monthly plans.</p>
<p>In a shared workspace, the owner decides for each person who can edit whether their use is charged to the workspace's balance or to their own. The workspace's balance is the company's account when the workspace belongs to a company, and otherwise the owner's. The owner sees what each person's use has cost.</p>
<p>Funds you add do not expire. Payments are not refundable, including when you close your account, except where the law requires a refund. We may look at a refund request case by case; a refund we agree to is paid back through Razorpay. We give notice before a price change. Non-payment may lead to suspension, and taxes are extra.</p>

<h2>4. Intellectual property</h2>
<p>You keep ownership of your content, and you grant us a limited licence to store and process it so the Service can work. We own the platform itself. If you send us feedback, we can use it.</p>

<h2>5. Disclaimers</h2>
<p>The Service is provided as is. AI output is not professional advice, we do not warrant its accuracy, and we do not guarantee uptime.</p>

<h2>6. Limitation of liability</h2>
<p>Our liability is capped at the fees you paid in the prior 12 months. We are not liable for indirect or consequential loss. Nothing here limits liability that cannot be excluded under Indian law.</p>

<h2>7. Termination</h2>
<p>You can close your account at any time in settings. We may suspend the Service for a material breach. Export your work before you close your account; deletion then follows our Privacy Policy.</p>

<h2>8. Governing law</h2>
<p>These Terms are governed by the laws of India, with exclusive jurisdiction in the courts of Bengaluru, India.</p>

<h2>9. Changes</h2>
<p>We give 14 days' notice of material changes. Continuing to use the Service means you accept them.</p>

<h2>10. Contact</h2>
<p>Simplesurface Technology Solutions Private Limited, joshua@simplesurface.ai, 235 Binnamangala, 2nd Floor, 13th Cross Road, 2nd Stage, Indiranagar, Bangalore North, Bengaluru, Karnataka 560038, India.</p>`;

const HTML_LEGAL_PRIVACY = `<h2>1. Who this covers</h2>
<p>It applies to Data Principals, meaning both visitors and registered users.</p>

<h2>2. What we collect</h2>
<p>Account details: your name, email and organisation. Your password is held by our sign-in provider, never by us. Usage data such as the pages and features you use, session, IP, and device. Documents you upload, which we do not use to train models. Payment details, handled by processors with no full card number stored. And any correspondence with us.</p>
<p>If you work with others in a workspace, we also keep the email addresses people are invited with, and what people write in the workspace's Team thread.</p><p>If you send us feedback from inside the app, we keep what you write, any picture you attach, the page you were on and, if you sent it from an answer, that answer, so we can look into it and reply. Feedback is deleted with your account.</p>

<h2>3. Purpose and lawful basis</h2>
<p>We process your data on the basis of consent, to run the Service, handle billing, keep things secure, improve the product in aggregated and de-identified form, provide support, and meet legal obligations. You can withdraw consent at any time. That will not affect earlier processing, and it may limit what you can use.</p>

<h2>4. Your rights</h2>
<p>You can access your data, correct or complete it, ask for erasure subject to legal retention, raise a grievance, and nominate someone to act for you. Write to joshua@simplesurface.ai.</p>

<h2>5. Retention</h2>
<p>We keep your data while your account is active. When you close your account, we delete your data straight away. Work in a workspace you share with others stays with them.</p>
<p>When you delete an item, such as a document or a chat, it stays in the Bin for 30 days and is then deleted for good. Uploaded documents follow the same rule: they are deleted with the item they belong to.</p>
<p>Deleted data can remain in our encrypted backups for up to 30 more days before those backups are overwritten.</p>
<p>Usage and billing records, such as what you were charged and when, are accounting records. We keep them as long as tax and accounting law requires (in India, up to 8 years). After you close your account they no longer name you.</p>
<p>Our request and error logs on Google Cloud are kept for up to 30 days.</p>
<p>For each message you send Simplesurface, we keep a record of what it was told and what it did, for up to 90 days. It holds your message and your earlier messages in that chat; what Simplesurface knew of your workspace, such as what was on your screen and your canvas, the names of your files, your simpledoc's title and headings, and who else is in the workspace; and each action it took and how it ended. It does not hold copies of your files.</p>
<p>Every save of a DOCX, XLSX or PPTX file keeps its own copy, so earlier versions can be opened. Those copies are deleted with the file. A simpledoc keeps its 50 newest versions, and every version saved when someone checks it in.</p>
<p>An invitation keeps the email address it was sent to. Lines in a workspace's Team thread cannot be edited or deleted, and stay with the workspace. When you close your account, the lines you wrote are deleted.</p>

<h2>6. Security</h2>
<p>We encrypt data at rest and in transit, control access, review our practices, and notify you of a breach as the law requires.</p>
<p>In a workspace you share, every member sees its simpledoc, files, sources and pictures, its Team thread, the blocks members share, who is in it and who is there now, and who has a document checked out. Your chats and your own canvas stay private to you. The workspace's owner also sees open invitations and what each person's use in the workspace has cost this month.</p>
<p>Simplesurface staff who run the Service can open a chat, and the record of each message described in section 5, to find and fix a problem or to test changes to Simplesurface. Each time they open one, we record who did and when. If we turn a record into a test, we keep that copy until we delete it.</p>

<h2>7. Companies we share data with</h2>
<p>To run the Service we send data to these companies, under our own accounts with them:</p>
<p>AI models: Fireworks AI, Together AI, OpenAI and OpenRouter answer your requests, and Anthropic writes short summaries of workspace content. They receive your prompts, the parts of your documents and sources needed for a task, and the research context, so they can produce an answer. OpenRouter is a backup route that passes a request to another AI host when our main hosts are unavailable.</p>
<p>Chat replies: Groq writes Simplesurface's chat replies and receives your messages and the context needed to answer them.</p>
<p>Zero data retention is on for our Together AI and Groq accounts, so they do not store your prompts or their responses.</p>
<p>Pictures: OpenAI draws the pictures Simplesurface makes for you, from a description Simplesurface writes. We store each picture with your workspace.</p>
<p>Web search: Exa receives the search queries Simplesurface writes for your requests and the addresses of the web pages Simplesurface reads. It never receives your documents. Exa's policy allows it to use search queries to improve its service.</p>
<p>Public data sources: the Federal Reserve Bank of St. Louis (FRED) and the World Bank receive the data search terms only, never your account details.</p>
<p>Service monitoring: Langfuse receives technical records of each request and AI call, such as timings, error codes and which model was used, so we can find and fix faults. These records can include a document's title, a file name, a web address or a search query, but never the content of your documents or Simplesurface's answers.</p>
<p>Sign-in: Clerk holds your name, email, password and sign-in records, and sends our sign-in emails.</p>
<p>Email: Resend sends our emails: invitations to a workspace, our replies to your feedback, and serious service notices. For an invitation it receives the address the invitation goes to, the name or email address of the person who sent it, and the workspace's name; for a reply or a notice, your name, your email address and the message.</p>
<p>Payments: Razorpay processes your payments in its own checkout. We never see your full card number.</p>
<p>Hosting: Google Cloud runs the Service, its database and backups, file storage, and the document editor. Upstash runs a short-lived cache for rate limits, for live document edits, and for resuming an answer if your connection drops: it holds Simplesurface's streamed answer text for up to an hour.</p>
<p>We never sell personal data.</p>

<h2>8. Cross-border transfers</h2>
<p>We are incorporated in India, and we store your data there: the Service, its database and file storage run on Google Cloud in Mumbai, our cache runs on Upstash in Mumbai, and Razorpay processes payments in India. Database backups are held in Google Cloud's Asia region.</p>
<p>To answer your requests we send data abroad. Clerk (sign-in), the FRED data service, and the AI hosts Fireworks AI, OpenRouter and Groq process data in the United States. Langfuse (service monitoring) runs in Ireland. Resend (our emails) processes data in Japan. Anthropic stores data in the United States and may process it in the US, Europe, Asia or Australia. OpenAI, Together AI, Exa, the World Bank, and the AI hosts OpenRouter passes requests to may process data in the US or other countries where they operate. Upstash and Langfuse may also process data in other countries where they operate.</p>
<p>We rely on safeguards consistent with the DPDP Act.</p>

<h2>9. Cookies</h2>
<p>We use only essential cookies, for sign-in and to keep the Service working. You can control these in your browser, though disabling them will break functionality.</p>

<h2>10. Children's data</h2>
<p>The Service is not directed at anyone under 18, and we do not knowingly collect their data. Contact our Grievance Officer with any concern.</p>

<h2>11. Grievance Officer</h2>
<p>Joshua Soans, joshua@simplesurface.ai, Simplesurface Technology Solutions Private Limited, 235 Binnamangala, 2nd Floor, 13th Cross Road, 2nd Stage, Indiranagar, Bangalore North, Bengaluru, Karnataka 560038, India. We acknowledge within 3 working days and aim to resolve within 30 days.</p>

<h2>12. Changes</h2>
<p>We let you know about material changes. Continuing to use the Service means you accept them.</p>`;

// ---------------------------------------------------------------------------
// Seed entries
// ---------------------------------------------------------------------------

interface SeedEntry {
  kind: "post" | "doc" | "legal" | "page";
  slug: string;
  title: string;
  excerpt?: string;
  bodyHtml: string;
  tags: string[];
  status: "draft" | "published";
  publishedAt: Date | null;
  docGroup?: string;
  sortOrder: number;
}

const NOW = new Date();

const ENTRIES: SeedEntry[] = [
  {
    kind: "post",
    slug: "introducing-simplesurface",
    title: "The AI-native way to do analyst work, in real Office files.",
    // Doubles as the post's standfirst (PageHeader renders the excerpt).
    excerpt:
      "Simplesurface is a workspace where you research, draft, and edit inside the actual .docx, .xlsx, and .pptx files your work lives in. Today we are opening early access.",
    bodyHtml: HTML_POST_INTRODUCING,
    tags: ["product", "launch"],
    status: "published",
    publishedAt: NOW,
    sortOrder: 0,
  },
  {
    kind: "doc",
    slug: "getting-started",
    title: "Getting started",
    excerpt:
      "Simplesurface is an AI-native workspace for analyst work in real DOCX, XLSX and PPTX files, in your browser. Nothing is converted, and the formatting survives.",
    bodyHtml: HTML_DOC_GETTING_STARTED,
    tags: [],
    status: "published",
    publishedAt: NOW,
    docGroup: "Getting started",
    sortOrder: 1,
  },
  {
    // The pricing route renders the pay-as-you-go card and the
    // FAQ from the route component, not from this body.
    // This row exists so the route stays DB-aware (published gate, and
    // admin-editable title/standfirst); the body is intentionally empty.
    kind: "page",
    slug: "pricing",
    title: "Honest pricing.",
    excerpt:
      "Pay as you go, in US dollars. You get the complete product from day one and pay only for the research you do, quoted before it starts. Every new account starts with $2.",
    bodyHtml: "",
    tags: [],
    status: "published",
    publishedAt: NOW,
    sortOrder: 0,
  },
  {
    kind: "legal",
    slug: "terms",
    title: "Terms of Service",
    excerpt:
      "Effective 30 October 2026. These Terms govern access to Simplesurface, operated by Simplesurface Technology Solutions Private Limited, incorporated in India.",
    bodyHtml: HTML_LEGAL_TERMS,
    tags: [],
    status: "published",
    publishedAt: NOW,
    sortOrder: 0,
  },
  {
    kind: "legal",
    slug: "privacy",
    title: "Privacy Policy",
    excerpt:
      "Effective 30 October 2026. Aligned with India's Digital Personal Data Protection Act, 2023. Operated by Simplesurface Technology Solutions Private Limited, India.",
    bodyHtml: HTML_LEGAL_PRIVACY,
    tags: [],
    status: "published",
    publishedAt: NOW,
    sortOrder: 1,
  },
];

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Use the elevated/migrator connection — marketing_content has no INSERT
  // RLS policy so inserts must run on the BYPASSRLS role, same as migrations
  // and the other seed scripts.
  const connectionString = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      "MIGRATIONS_DATABASE_URL or DATABASE_URL must be set. Copy .env.example to apps/api/.env and retry."
    );
    process.exit(1);
  }

  const client = postgres(connectionString, { idle_timeout: 5, max: 2 });
  const db = drizzle(client);

  try {
    // Find the earliest admin user to attribute authorship.
    const adminRows = await db
      .select({ id: users.id })
      .from(users)
      .where(
        sql`(${users.role} = 'admin' OR ${users.isAdmin} = true) AND ${users.deletedAt} IS NULL`
      )
      .orderBy(users.createdAt)
      .limit(1);

    if (adminRows.length === 0) {
      console.warn("no admin user found; skipping marketing content seed");
      await client.end();
      process.exit(0);
    }

    const adminId = adminRows[0].id;
    console.log(`Using admin user ${adminId} for authorship.`);

    let inserted = 0;
    let skipped = 0;

    for (const entry of ENTRIES) {
      // Idempotency: check for a live (non-deleted) row with the same kind+slug.
      const existing = await db
        .select({ id: marketingContent.id })
        .from(marketingContent)
        .where(
          and(
            eq(marketingContent.kind, entry.kind),
            eq(marketingContent.slug, entry.slug),
            isNull(marketingContent.deletedAt)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        console.log(`skip  ${entry.kind}/${entry.slug}`);
        skipped++;
        continue;
      }

      await db.insert(marketingContent).values({
        kind: entry.kind,
        slug: entry.slug,
        title: entry.title,
        excerpt: entry.excerpt ?? null,
        bodyJson: {},
        bodyHtml: entry.bodyHtml,
        tags: entry.tags,
        status: entry.status,
        publishedAt: entry.publishedAt,
        docGroup: entry.docGroup ?? null,
        sortOrder: entry.sortOrder,
        createdByUserId: adminId,
        updatedByUserId: adminId,
      });

      console.log(`insert ${entry.kind}/${entry.slug}`);
      inserted++;
    }

    console.log(`\nMarketing content seed complete — ${inserted} inserted, ${skipped} skipped.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("seed-marketing-content failed:", err);
  process.exit(1);
});
