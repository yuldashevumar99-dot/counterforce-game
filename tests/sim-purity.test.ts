import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The backstop for STANDARDS.md §1.1.
 *
 * It reads every file inside `src/sim/**` and `src/design/**` and bans the symbols below by plain
 * text search. A lint config gets reorganised, a path glob gets subtly wrong, and a rule that
 * silently stops matching looks exactly like a rule that is passing. This one cannot drift.
 *
 * Why these symbols and not others: `Math.exp`, `Math.pow`, `Math.atan2` and the trig and log
 * families are implementation-approximated in ECMAScript. The spec does not require correct
 * rounding, so V8, JavaScriptCore and SpiderMonkey may each return a different final bit — and so
 * may two versions of V8. A simulation that must produce a byte-identical state from the same seed
 * cannot contain any of them. `Math.sqrt` is fine and permitted: IEEE-754 requires it to be exactly
 * rounded.
 *
 * This file must never be deleted.
 */

const SCANNED_DIRECTORIES = ["src/sim", "src/design"];

/**
 * Each entry is matched against source with comments and string literals blanked out. `\b` after
 * `log` is what keeps `Math.log10` from also reporting as `Math.log`: in `Math.log10` the `g` is
 * followed by a digit, so there is no word boundary there.
 */
const BANNED: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "Math.random", pattern: /\bMath\s*\.\s*random\b/ },
  { label: "Date.now", pattern: /\bDate\s*\.\s*now\b/ },
  { label: "new Date", pattern: /\bnew\s+Date\b/ },
  { label: "performance.now", pattern: /\bperformance\s*\.\s*now\b/ },
  { label: "Math.exp", pattern: /\bMath\s*\.\s*exp\b/ },
  { label: "Math.pow", pattern: /\bMath\s*\.\s*pow\b/ },
  { label: "** (exponentiation)", pattern: /\*\*/ },
  { label: "Math.atan2", pattern: /\bMath\s*\.\s*atan2\b/ },
  { label: "Math.sin", pattern: /\bMath\s*\.\s*sin\b/ },
  { label: "Math.cos", pattern: /\bMath\s*\.\s*cos\b/ },
  { label: "Math.tan", pattern: /\bMath\s*\.\s*tan\b/ },
  { label: "Math.log", pattern: /\bMath\s*\.\s*log\b/ },
  { label: "Math.log2", pattern: /\bMath\s*\.\s*log2\b/ },
  { label: "Math.log10", pattern: /\bMath\s*\.\s*log10\b/ },
  { label: "Math.cbrt", pattern: /\bMath\s*\.\s*cbrt\b/ },
  { label: "Math.hypot", pattern: /\bMath\s*\.\s*hypot\b/ },
];

/**
 * Vitest transforms this file through Vite, so `import.meta.url` is not a `file:` URL and
 * `fileURLToPath` throws on it. `process.cwd()` is the Vite root, which is the repo root — and the
 * "scans at least one file" assertion below is what catches it if that ever stops being true.
 */
const REPO_ROOT = `${process.cwd()}${sep}`;

function collectTypeScriptFiles(absoluteDir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch {
    return; // A missing folder has nothing to scan.
  }
  // Sorted so a failure report is stable between runs and between machines.
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = join(absoluteDir, entry.name);
    if (entry.isDirectory()) collectTypeScriptFiles(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
}

/**
 * Blank out comments and string literals, preserving every newline so reported line numbers stay
 * true. Without this the `**` pattern matches every JSDoc opener in the codebase, and a banned name
 * mentioned in prose — as it is throughout this project's comments — reads as a violation.
 *
 * Regex literals are not handled. There are none under the scanned paths, and the simulation has no
 * reason to grow one; if that ever changes this function needs a case, not a suppression.
 */
function blankLineComment(source: string, out: string[], start: number): number {
  let i = start;
  while (i < source.length && source[i] !== "\n") out[i++] = " ";
  return i;
}

function blankBlockComment(source: string, out: string[], start: number): number {
  let i = start;
  while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
    if (source[i] !== "\n") out[i] = " ";
    i++;
  }
  if (i < source.length) {
    out[i++] = " ";
    out[i++] = " ";
  }
  return i;
}

function blankStringLiteral(source: string, out: string[], start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length && source[i] !== quote) {
    if (source[i] === "\\") out[i++] = " "; // skip the escaped character with the backslash
    if (i < source.length && source[i] !== "\n") out[i] = " ";
    i++;
  }
  return i < source.length ? i + 1 : i;
}

function blankCommentsAndStrings(source: string): string {
  const out = source.split("");
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    // Order matters: a line comment is consumed whole, so an apostrophe inside one — "don't" — can
    // never open a string literal that then swallows the rest of the file.
    if (ch === "/" && next === "/") i = blankLineComment(source, out, i);
    else if (ch === "/" && next === "*") i = blankBlockComment(source, out, i);
    else if (ch === '"' || ch === "'" || ch === "`") i = blankStringLiteral(source, out, i);
    else i++;
  }
  return out.join("");
}

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly text: string;
}

function scan(relativeFile: string, source: string, out: Violation[]): void {
  const lines = blankCommentsAndStrings(source).split("\n");
  const originalLines = source.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n] ?? "";
    for (const banned of BANNED) {
      if (banned.pattern.test(line)) {
        out.push({
          file: relativeFile,
          line: n + 1,
          symbol: banned.label,
          text: (originalLines[n] ?? "").trim(),
        });
      }
    }
  }
}

describe("simulation purity", () => {
  const files: string[] = [];
  for (const dir of SCANNED_DIRECTORIES) collectTypeScriptFiles(join(REPO_ROOT, dir), files);

  it("scans at least one file, so it cannot pass by finding nothing", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("contains no banned non-deterministic symbol under src/sim or src/design", () => {
    const violations: Violation[] = [];
    for (const absolute of files) {
      const relative = absolute.slice(REPO_ROOT.length).replace(/\\/g, "/");
      scan(relative, readFileSync(absolute, "utf8"), violations);
    }
    const report = violations.map((v) => `${v.file}:${v.line}  ${v.symbol}  ->  ${v.text}`).join("\n");
    expect(report, `STANDARDS.md §1.1 violations:\n${report}`).toBe("");
  });
});
