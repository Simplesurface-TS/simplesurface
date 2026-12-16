import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { canvasTemplates } from "./schema.js";

const templates = [
  {
    name: "Competitive Analysis",
    description: "SWOT framework with competitor comparison table and strategic groups",
    category: "analysis",
    isBuiltin: true,
    blocks: [
      {
        id: "t1-overview",
        type: "text",
        x: 40,
        y: 40,
        width: 400,
        height: 80,
        data: { type: "text", content: "Competitive Analysis — [Market Name]" },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t1-players",
        type: "table",
        x: 40,
        y: 160,
        width: 600,
        height: 240,
        data: {
          type: "table",
          columns: [
            { id: "c1", name: "Company", type: "text" },
            { id: "c2", name: "Revenue", type: "currency" },
            { id: "c3", name: "Market Share", type: "percentage" },
            { id: "c4", name: "Key Strength", type: "text" },
          ],
          rows: [
            { id: "r1", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r2", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r3", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r4", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r5", cells: { c1: "", c2: "", c3: "", c4: "" } },
          ],
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t1-strengths",
        type: "note",
        x: 680,
        y: 40,
        width: 240,
        height: 160,
        data: { type: "note", content: "Strengths\n...", category: "insight", collapsed: false },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t1-weaknesses",
        type: "note",
        x: 940,
        y: 40,
        width: 240,
        height: 160,
        data: { type: "note", content: "Weaknesses\n...", category: "question", collapsed: false },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t1-opportunities",
        type: "note",
        x: 680,
        y: 220,
        width: 240,
        height: 160,
        data: {
          type: "note",
          content: "Opportunities\n...",
          category: "insight",
          collapsed: false,
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t1-threats",
        type: "note",
        x: 940,
        y: 220,
        width: 240,
        height: 160,
        data: { type: "note", content: "Threats\n...", category: "question", collapsed: false },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  },
  {
    name: "Market Sizing",
    description: "TAM/SAM/SOM framework with growth drivers and regional breakdown",
    category: "sizing",
    isBuiltin: true,
    blocks: [
      {
        id: "t2-title",
        type: "text",
        x: 40,
        y: 40,
        width: 400,
        height: 80,
        data: { type: "text", content: "Market Sizing — [Industry]" },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t2-tam",
        type: "table",
        x: 40,
        y: 160,
        width: 500,
        height: 200,
        data: {
          type: "table",
          columns: [
            { id: "c1", name: "Metric", type: "text" },
            { id: "c2", name: "Value", type: "currency" },
            { id: "c3", name: "Growth Rate", type: "percentage" },
          ],
          rows: [
            { id: "r1", cells: { c1: "TAM", c2: "", c3: "" } },
            { id: "r2", cells: { c1: "SAM", c2: "", c3: "" } },
            { id: "r3", cells: { c1: "SOM", c2: "", c3: "" } },
          ],
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t2-drivers",
        type: "note",
        x: 580,
        y: 160,
        width: 260,
        height: 200,
        data: {
          type: "note",
          content: "Growth Drivers\n1. ...\n2. ...\n3. ...",
          category: "insight",
          collapsed: false,
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t2-regional",
        type: "table",
        x: 40,
        y: 400,
        width: 500,
        height: 200,
        data: {
          type: "table",
          columns: [
            { id: "c1", name: "Region", type: "text" },
            { id: "c2", name: "Market Size", type: "currency" },
            { id: "c3", name: "Share", type: "percentage" },
          ],
          rows: [
            { id: "r1", cells: { c1: "North America", c2: "", c3: "" } },
            { id: "r2", cells: { c1: "Europe", c2: "", c3: "" } },
            { id: "r3", cells: { c1: "Asia-Pacific", c2: "", c3: "" } },
            { id: "r4", cells: { c1: "Rest of World", c2: "", c3: "" } },
          ],
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  },
  {
    name: "Quarterly Report",
    description:
      "Standard quarterly research report structure with exec summary, metrics, and outlook",
    category: "report",
    isBuiltin: true,
    blocks: [
      {
        id: "t3-title",
        type: "text",
        x: 40,
        y: 40,
        width: 500,
        height: 80,
        data: { type: "text", content: "Q_ 20__ — [Topic] Report" },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t3-summary",
        type: "note",
        x: 40,
        y: 160,
        width: 340,
        height: 200,
        data: {
          type: "note",
          content: "Executive Summary\nKey findings...",
          category: "insight",
          collapsed: false,
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t3-metrics",
        type: "table",
        x: 420,
        y: 160,
        width: 500,
        height: 200,
        data: {
          type: "table",
          columns: [
            { id: "c1", name: "KPI", type: "text" },
            { id: "c2", name: "This Quarter", type: "number" },
            { id: "c3", name: "Last Quarter", type: "number" },
            { id: "c4", name: "Change", type: "percentage" },
          ],
          rows: [
            { id: "r1", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r2", cells: { c1: "", c2: "", c3: "", c4: "" } },
            { id: "r3", cells: { c1: "", c2: "", c3: "", c4: "" } },
          ],
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t3-outlook",
        type: "note",
        x: 40,
        y: 400,
        width: 340,
        height: 160,
        data: {
          type: "note",
          content: "Outlook & Recommendations\n...",
          category: "todo",
          collapsed: false,
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "t3-competitive",
        type: "note",
        x: 420,
        y: 400,
        width: 280,
        height: 160,
        data: {
          type: "note",
          content: "Competitive Moves\n...",
          category: "reference",
          collapsed: false,
        },
        tags: [],
        locked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  },
];

async function seed() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }

  const client = postgres(connectionString, { max: 1 });
  const db = drizzle(client);

  console.log("Seeding canvas templates...");

  for (const t of templates) {
    await db.insert(canvasTemplates).values(t).onConflictDoNothing();
  }

  console.log(`Seeded ${templates.length} templates.`);
  await client.end();
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
