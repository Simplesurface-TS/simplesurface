// Tiny hand-written PDFs, so the tests need no fixture files and no extra dependency.
// A page is a list of lines; a line is a string, or an array of cells laid out across the page like a table row.

export type Line = string | string[];

function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function pageStream(lines: Line[]): string {
  const ops: string[] = ["BT", "/F1 11 Tf"];
  let y = 760;
  for (const line of lines) {
    const cells = typeof line === "string" ? [line] : line;
    cells.forEach((cell, i) => {
      ops.push(`1 0 0 1 ${72 + i * 160} ${y} Tm (${esc(cell)}) Tj`);
    });
    y -= Math.min(16, 700 / lines.length);
  }
  ops.push("ET");
  return ops.join("\n");
}

export function makePdf(pages: Line[][]): Uint8Array {
  const objs: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, i) => {
    const id = 4 + i * 2;
    const stream = pageStream(lines);
    objs[id] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`;
    objs[id + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++)
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
