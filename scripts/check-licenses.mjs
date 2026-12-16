#!/usr/bin/env node
/**
 * Production-dependency licence gate for the workspace.
 *
 * Walks every workspace package's production dependency tree via
 * `pnpm licenses list --prod --json` (no extra dependency) and fails on
 * copyleft / SSPL / unknown licences unless listed in license-allowlist.json.
 *
 * Usage: node scripts/check-licenses.mjs
 *        node scripts/check-licenses.mjs --report   # print full table, still exit non-zero on fails
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWLIST_PATH = join(ROOT, "scripts", "license-allowlist.json");

/** Normalised licence strings that are never acceptable in production. */
const FORBIDDEN = [
  /^gpl(\b|-)/i,
  /^agpl(\b|-)/i,
  /^lgpl/i, // LGPL with static bundling risk; disallow until reviewed onto allowlist
  /^sspl/i,
  /server side public license/i,
  /affero/i,
];

const KNOWN_OK = new Set(
  [
    "MIT",
    "Apache-2.0",
    "Apache 2.0",
    "BSD",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BSD-3-Clause-Clear",
    "ISC",
    "0BSD",
    "CC0-1.0",
    "Unlicense",
    "BlueOak-1.0.0",
    "Python-2.0",
    "PSF-2.0",
    "MPL-2.0",
    "Artistic-2.0",
    "Zlib",
    "WTFPL",
    "PostgreSQL",
    "OpenSSL",
    "MIT-0",
    "CC-BY-3.0",
    "CC-BY-4.0",
    "OFL-1.1", // SIL Open Font Licence — fonts only
    "(MIT OR CC0-1.0)",
    "(MIT OR Apache-2.0)",
    "(Apache-2.0 OR MIT)",
    "(BSD-2-Clause OR MIT OR Apache-2.0)",
    "(MIT AND CC-BY-3.0)",
    "(MIT AND Zlib)",
    "(MIT AND BSD-3-Clause)",
    "Apache-2.0 AND MIT",
    "MIT AND ISC",
  ].map((s) => s.toLowerCase())
);

function loadAllowlist() {
  if (!existsSync(ALLOWLIST_PATH)) return {};
  const raw = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
  return raw.packages && typeof raw.packages === "object" ? raw.packages : {};
}

function isForbidden(license) {
  const s = String(license || "").trim();
  if (!s || s === "Unknown" || /^unknown$/i.test(s)) return "unknown";
  for (const re of FORBIDDEN) {
    if (re.test(s)) return "forbidden";
  }
  // Multi-licence expressions: fail if any OR-alternative is forbidden-only,
  // but allow if at least one known-ok alternative exists (handled below).
  return null;
}

/** Allowlist keys: `name@version`, `name@*`, or a name prefix glob `prefix-*@*` / `prefix-*@1.2.3`. */
function isAllowlisted(allowlist, name, version) {
  if (allowlist[`${name}@${version}`] || allowlist[`${name}@*`]) return true;
  for (const key of Object.keys(allowlist)) {
    const at = key.lastIndexOf("@");
    if (at <= 0) continue;
    const namePat = key.slice(0, at);
    const verPat = key.slice(at + 1);
    if (verPat !== "*" && verPat !== version) continue;
    if (namePat.endsWith("*") && name.startsWith(namePat.slice(0, -1))) return true;
  }
  return false;
}

function isOk(license, allowlist, name, version) {
  const s = String(license || "").trim();
  if (isAllowlisted(allowlist, name, version)) return { ok: true, via: "allowlist" };

  const forbiddenKind = isForbidden(s);
  if (forbiddenKind === "unknown") return { ok: false, reason: "unknown" };
  if (forbiddenKind === "forbidden") return { ok: false, reason: "forbidden" };

  if (KNOWN_OK.has(s.toLowerCase())) return { ok: true, via: "allow" };

  // SPDX OR: dual-licence — OK if we can choose a known-permissive option (e.g. MIT OR GPL).
  if (/\s+OR\s+/i.test(s)) {
    const parts = s.split(/\s+OR\s+/i).map((p) => p.replace(/^\(|\)$/g, "").trim());
    if (parts.some((p) => KNOWN_OK.has(p.toLowerCase()))) return { ok: true, via: "allow-or" };
  }

  // SPDX AND: OK only when every conjunct is known-permissive.
  if (/\s+AND\s+/i.test(s)) {
    const parts = s.split(/\s+AND\s+/i).map((p) => p.replace(/^\(|\)$/g, "").trim());
    if (parts.length && parts.every((p) => KNOWN_OK.has(p.toLowerCase()))) {
      return { ok: true, via: "allow-and" };
    }
  }

  return { ok: false, reason: "unreviewed" };
}

function runPnpmLicenses() {
  // Prefer the packageManager pin (pnpm 10.x). Local shells often still have
  // pnpm 9 on PATH, which refuses this repo's engines field.
  const env = {
    ...process.env,
    npm_config_engine_strict: "false",
    PNPM_IGNORE_ENGINE_REQUIREMENTS: "1",
  };
  const attempts = [
    ["pnpm", ["licenses", "list", "--prod", "--json"]],
    ["npx", ["--yes", "pnpm@10.34.4", "licenses", "list", "--prod", "--json"]],
  ];
  let lastErr = "";
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, {
      cwd: ROOT,
      encoding: "utf8",
      env,
      maxBuffer: 32 * 1024 * 1024,
      shell: true,
    });
    if (r.status === 0 && r.stdout) {
      try {
        return JSON.parse(r.stdout);
      } catch (e) {
        lastErr = `JSON parse failed after ${cmd}: ${e}`;
        continue;
      }
    }
    lastErr = (r.stderr || r.stdout || `exit ${r.status}`).toString();
  }
  console.error("pnpm licenses list --prod --json failed:");
  console.error(lastErr);
  process.exit(2);
}

/**
 * pnpm licenses --json shape (pnpm 9+/10):
 * { "MIT": [ { name, versions, paths, ... }, ... ], "Apache-2.0": [...] }
 */
function flatten(licenseMap) {
  const rows = [];
  for (const [license, pkgs] of Object.entries(licenseMap)) {
    if (!Array.isArray(pkgs)) continue;
    for (const pkg of pkgs) {
      const name = pkg.name || pkg;
      const versions = pkg.versions || (pkg.version ? [pkg.version] : ["?"]);
      for (const version of versions) {
        rows.push({ name, version, license });
      }
    }
  }
  return rows;
}

function main() {
  const wantReport = process.argv.includes("--report");
  const allowlist = loadAllowlist();
  const map = runPnpmLicenses();
  const rows = flatten(map).sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name)
  );

  // Deduplicate name@version
  const seen = new Set();
  const unique = [];
  for (const row of rows) {
    const k = `${row.name}@${row.version}`;
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(row);
  }

  const fails = [];
  const ok = [];
  for (const row of unique) {
    // Skip our own workspace packages (private, linked)
    if (String(row.name).startsWith("@simplesurface/")) {
      ok.push(row);
      continue;
    }
    const verdict = isOk(row.license, allowlist, row.name, row.version);
    if (verdict.ok) ok.push(row);
    else fails.push({ ...row, reason: verdict.reason });
  }

  if (wantReport || fails.length) {
    console.log(`# Production dependency licences (${unique.length} packages)\n`);
    console.log("| Package | Version | Licence | Status |");
    console.log("| --- | --- | --- | --- |");
    for (const row of unique) {
      const fail = fails.find((f) => f.name === row.name && f.version === row.version);
      const status = fail ? `FAIL (${fail.reason})` : "ok";
      console.log(`| ${row.name} | ${row.version} | ${row.license} | ${status} |`);
    }
    console.log("");
  }

  if (fails.length) {
    console.error(`Licence gate failed: ${fails.length} package(s):\n`);
    for (const f of fails) {
      console.error(`  - ${f.name}@${f.version}: ${f.license} [${f.reason}]`);
    }
    console.error(
      `\nAdd a reviewed entry to scripts/license-allowlist.json, or replace the dependency.`
    );
    process.exit(1);
  }

  console.log(`Licence gate passed: ${ok.length} production packages reviewed.`);
}

main();
