/**
 * @simplesurface/simpledoc — DOM-free core.
 *
 * Safe to import from the Fastify API and any server context: the
 * schema, the markdown/HTML/plain-text serializers, and the Yjs state
 * helpers. The browser-only editor extensions live behind the
 * `@simplesurface/simpledoc/client` subpath — never import that from
 * server code.
 */
export { coreExtensions, schema, HEADING_LEVELS, TEXT_ALIGN_TYPES } from "./schema.js";
export {
  docToHTML,
  docToMarkdown,
  docToPlainText,
  markdownToDoc,
  wordCount,
  emptyDocJSON,
  idComment,
  type DocToMarkdownOptions,
  type SimpleDocJSON,
} from "./serialize.js";
export {
  applyMarkdownEdit,
  applyMarkdownEditToDoc,
  applyDocJSONToDoc,
  isBlankDocJSON,
  deriveSnapshot,
  emptyStateUpdate,
  FRAGMENT_KEY,
  type MarkdownEditMode,
  type SimpleDocSnapshot,
  // Smart update — section ops + the managed Sources section.
  applySectionOps,
  ensureYIds,
  filingBlocksJSON,
  filingMarkOf,
  removeFilingBlocks,
  removeSources,
  printableSources,
  sectionHashesOfYDoc,
  sourcesOfYDoc,
  writeSourcesSection,
  type RemoveFilingResult,
  type SectionOp,
  type SectionOpResult,
} from "./yjs.js";
// Smart update — stable block ids, the chart block, the document map, Sources merge.
export {
  BID_TYPES,
  BLOCK_ID_ATTR,
  FILING_ATTR,
  FILING_BLOCK_TYPES,
  ID_ATTR,
  NON_CONTENT_ATTRS,
  blockIdOf,
  topIdKey,
  newId,
  ensureIdsJSON,
  collectIdsJSON,
} from "./ids.js";
export {
  BlockIds,
  Chart,
  CHART_KINDS,
  blockIdsPlugin,
  type ChartAttrs,
  type ChartKind,
} from "./nodes.js";
export {
  documentMap,
  sectionHashes,
  blocksHash,
  layoutOf,
  isSourcesHeading,
  type DocMap,
  type DocMapSection,
  type DocMapTable,
  type DocMapChart,
  type DocMapFigure,
  type SourceEntry,
} from "./map.js";
// edit_simpledoc — Moe's four block ops (replace, insert after, delete, move), their undo, and the caret guard.
export {
  applyBlockOps,
  applyInverseOps,
  blockHashes,
  caretBlockIds,
  TOP_ANCHOR,
  type BlockFailure,
  type BlockOp,
  type BlockOpsResult,
  type InverseOp,
  type InverseResult,
} from "./blocks.js";
export {
  mergeSources,
  citationNumbersIn,
  docCitationsToD,
  linkCitationNumbers,
  resolveDocCitations,
  planSources,
  renumberCitations,
  type IncomingSource,
  type MergeSourcesResult,
  type SourcePlan,
} from "./sources.js";
// Smart update — chart data (builder C): table -> numbers for the chart view and the Word builder.
export {
  chartSpecFromDoc,
  chartSpecFromTable,
  parseNumericCell,
  tableCaption,
  tableColumns,
  isChartError,
  type ChartSpec,
  type ChartSeries,
  type ChartSpecError,
  type ChartTableAttrs,
  type ParsedNumber,
} from "./chart-data.js";
