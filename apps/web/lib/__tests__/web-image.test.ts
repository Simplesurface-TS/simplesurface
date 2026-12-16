/**
 * What the web image ships beside the standalone server (apps/web/Dockerfile, final stage): the files the server reads
 * from disk at request time. CTO review of #1331 (27 Nov): /sitemap.xml is drawn per request and lists the docs pages,
 * read from packages/shared/help by lib/help-content.ts; the image did not ship that folder, so live already logged
 * "The help pages were not found" on each hourly redraw and served the build's copy.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dockerfile = fs.readFileSync(path.join(__dirname, "../../Dockerfile"), "utf8");
const finalStage = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));

describe("the web image", () => {
  it("ships the help pages where lib/help-content.ts finds them, walking up from apps/web", () => {
    expect(finalStage).toMatch(
      /^COPY --from=builder\b.*\s\/app\/packages\/shared\/help \.\/packages\/shared\/help$/m
    );
  });

  it("still ships the skills the web reads at request time", () => {
    expect(finalStage).toMatch(
      /^COPY --from=builder\b.*\s\/app\/packages\/shared\/skills \.\/packages\/shared\/skills$/m
    );
  });
});
