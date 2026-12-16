/**
 * File-type icon: a neutral page with a folded corner and a small glyph per type, for DOCX / PPTX / XLSX / PDF.
 *
 * 22 Oct 2026 (CEO): no Microsoft product names or look-alike logos anywhere in the product, so there are no W / P / X
 * letters and no tile shapes copied from the brands. Each type is told apart by its glyph (text lines, a slide, a
 * grid, "PDF"), and, since the CEO asked for colour again, by a type colour that only alludes to the familiar office
 * colours: DOCX blue, XLSX green, PPTX orange-red. The page takes a soft tint of the colour with the colour as its
 * outline and glyph ink; the tint is light and the ink dark enough to read on both the light and the dark theme.
 * PDF stays neutral.
 *
 * simple.docs keep their own glyph on the amber accent: our format, our colour.
 */

interface OfficeIconProps {
  kind: "word" | "ppt" | "excel" | "pdf" | "simpledoc" | "simpleslides";
  size?: number;
  /**
   * Optional className for layout escape hatches (margin, etc.).
   * The colored fill is owned by the icon — overriding text color
   * via className will not work and is intentionally not supported.
   */
  className?: string;
}

const KIND_LABEL: Record<Exclude<OfficeIconProps["kind"], "simpledoc" | "simpleslides">, string> = {
  word: "DOCX document",
  ppt: "PPTX slides",
  excel: "XLSX spreadsheet",
  pdf: "PDF document",
};

type FileKind = Exclude<OfficeIconProps["kind"], "simpledoc" | "simpleslides">;

/** The page's outline and paper (a soft tint), and the glyph's ink, per type. One place to change a type's colour. */
const PALETTE: Record<FileKind, { ink: string; fill: string }> = {
  word: { ink: "#2B579A", fill: "#E6EDF8" },
  excel: { ink: "#217346", fill: "#E2F1E9" },
  ppt: { ink: "#C43E1C", fill: "#FBE8E2" },
  pdf: { ink: "#1A2233", fill: "#FFFFFF" },
};

/** The small mark inside the page that names the type. */
function glyph(kind: FileKind) {
  const GLYPH_INK = PALETTE[kind].ink;
  if (kind === "word")
    return (
      <g fill={GLYPH_INK}>
        <rect x="4.5" y="7" width="7" height="1" rx="0.5" />
        <rect x="4.5" y="9.25" width="7" height="1" rx="0.5" />
        <rect x="4.5" y="11.5" width="4.5" height="1" rx="0.5" />
      </g>
    );
  if (kind === "ppt")
    return (
      <g>
        <rect
          x="4"
          y="7"
          width="8"
          height="5.5"
          rx="0.6"
          fill="none"
          stroke={GLYPH_INK}
          strokeWidth="1"
        />
        <rect x="5.5" y="9.75" width="1.2" height="1.75" fill={GLYPH_INK} />
        <rect x="7.4" y="8.75" width="1.2" height="2.75" fill={GLYPH_INK} />
        <rect x="9.3" y="9.25" width="1.2" height="2.25" fill={GLYPH_INK} />
      </g>
    );
  if (kind === "excel")
    return (
      <g fill="none" stroke={GLYPH_INK} strokeWidth="0.9">
        <rect x="4" y="7" width="8" height="6" rx="0.5" />
        <line x1="4" y1="9" x2="12" y2="9" />
        <line x1="4" y1="11" x2="12" y2="11" />
        <line x1="7" y1="7" x2="7" y2="13" />
      </g>
    );
  return (
    <text
      x="8"
      y="10.4"
      fontFamily="var(--font-body)"
      fontSize="4.2"
      fontWeight={700}
      fill={GLYPH_INK}
      textAnchor="middle"
      dominantBaseline="middle"
    >
      PDF
    </text>
  );
}

export function OfficeIcon({ kind, size = 16, className }: OfficeIconProps) {
  // simple.docs get a native glyph — a document mark rather than a
  // letterform — on the amber accent (var(--color-accent-amber-dark)),
  // distinguishing them at a glance from the imported DOCX, PPTX and XLSX files.
  if (kind === "simpledoc") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        role="img"
        aria-label="simpledoc"
        className={className}
      >
        <rect x="0" y="0" width="16" height="16" rx="2.5" fill="#B0842E" />
        <rect x="4" y="4.25" width="8" height="1.4" rx="0.7" fill="#FFFFFF" />
        <rect x="4" y="7.3" width="8" height="1.4" rx="0.7" fill="#FFFFFF" />
        <rect x="4" y="10.35" width="5" height="1.4" rx="0.7" fill="#FFFFFF" />
      </svg>
    );
  }

  // simpleslides (a deck Moe made as HTML pages): the same amber tile as a simpledoc, with a slide and its bars, so it
  // is ours at a glance and never mistaken for a PPTX file.
  if (kind === "simpleslides") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        role="img"
        aria-label="simpleslides"
        className={className}
      >
        <rect x="0" y="0" width="16" height="16" rx="2.5" fill="#B0842E" />
        <rect x="2.75" y="3.5" width="10.5" height="7.5" rx="1" fill="#FFFFFF" />
        <rect x="4.5" y="7.5" width="1.6" height="2.2" fill="#B0842E" />
        <rect x="7.2" y="6" width="1.6" height="3.7" fill="#B0842E" />
        <rect x="9.9" y="5" width="1.6" height="4.7" fill="#B0842E" />
        <rect x="7.25" y="11" width="1.5" height="2" fill="#FFFFFF" />
      </svg>
    );
  }

  const label = KIND_LABEL[kind];
  const PAGE_INK = kind === "pdf" ? "#5B6576" : PALETTE[kind].ink;
  const PAGE_FILL = PALETTE[kind].fill;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role="img"
      aria-label={label}
      className={className}
    >
      {/* A page with its top-right corner folded. */}
      <path
        d="M3 1.5h7l3.5 3.5v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-11.5a1 1 0 0 1 1-1z"
        fill={PAGE_FILL}
        stroke={PAGE_INK}
        strokeWidth="1"
        strokeLinejoin="round"
      />
      <path
        d="M10 1.5v3.5h3.5"
        fill="none"
        stroke={PAGE_INK}
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {glyph(kind)}
    </svg>
  );
}
