// Dev-only: teach the local pcf-start harness to hand Lookup.* columns a real
// EntityReference OBJECT instead of the plain CSV string.
//
// Why this exists
// ---------------
// The harness builds every record value through two functions (see pcf-start/harness.js):
//   getValue(col)          -> convert(rawCsvString, selectedType)
//   getFormattedValue(col) -> format(convert(rawCsvString, selectedType), selectedType)
// `convert`/`format` only special-case Decimal, FP, Currency, OptionSet, Whole.None,
// DateAndTime and TwoOptions. Every Lookup.* type hits the default branch, so both accessors
// return the same plain string and the object shape Dataverse actually sends
// ({ id, name, entityType }) can never appear locally.
//
// This patch changes only those two default branches:
//   convert: for a Lookup.* column, wrap the CSV text in { id, name, entityType }.
//            A cell containing ";" becomes an ARRAY of such objects, which is how a
//            PartyList arrives.
//   format:  for a Lookup.* value, return the name(s) — what the platform renders.
//
// It edits node_modules, so it is wiped by `npm install` — re-run it afterwards. It is
// idempotent and refuses to run against a bundle it does not recognise.
//
// Usage:  node scripts/patch-harness-lookups.mjs            (from powermaster/)
//         node scripts/patch-harness-lookups.mjs --restore  (undo)

import { readFileSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const harnessPath = join(here, "..", "controls", "datatable", "node_modules", "pcf-start", "harness.js");
const backupPath = `${harnessPath}.orig`;

// The exact tails of the two default branches, verified unique in pcf-start 1.51.x.
const CONVERT_ANCHOR = "default:r=e}return r}";
const FORMAT_ANCHOR = "default:return e.toString()}}";
const MARKER = "__pmLookupPatch";

// Injected into `convert`: a Lookup.* column yields EntityReference object(s).
const CONVERT_PATCH =
  "default:r=/^Lookup\\./.test(t)?" +
  `(function ${MARKER}(v){` +
  "var mk=function(s,i){s=String(s).trim();return{id:'00000000-0000-0000-0000-'+String(i).padStart(12,'0'),name:s,entityType:'mock'};};" +
  "var s=String(v);" +
  "return s.indexOf(';')>=0?s.split(';').filter(function(p){return p.trim();}).map(mk):mk(s,1);" +
  "})(e):e}return r}";

// Injected into `format`: a Lookup.* value renders as its name(s), like the platform does.
const FORMAT_PATCH =
  "default:if(/^Lookup\\./.test(t)&&e&&typeof e==='object')" +
  "return Array.isArray(e)?e.map(function(x){return x&&x.name?x.name:'';}).filter(Boolean).join(', '):(e.name||'');" +
  "return e.toString()}}";

const restore = process.argv.includes("--restore");

if (!existsSync(harnessPath)) {
  console.error(`harness not found: ${harnessPath}\nRun npm install in controls/datatable first.`);
  process.exit(1);
}

if (restore) {
  if (!existsSync(backupPath)) {
    console.error("no backup found — nothing to restore.");
    process.exit(1);
  }
  copyFileSync(backupPath, harnessPath);
  console.log("harness restored to the original pcf-start bundle.");
  process.exit(0);
}

let source = readFileSync(harnessPath, "utf8");

if (source.includes(MARKER)) {
  console.log("harness already patched — nothing to do.");
  process.exit(0);
}

for (const [name, anchor] of [
  ["convert", CONVERT_ANCHOR],
  ["format", FORMAT_ANCHOR],
]) {
  const count = source.split(anchor).length - 1;
  if (count !== 1) {
    console.error(
      `refusing to patch: the ${name} anchor matched ${count} times, expected exactly 1.\n` +
        "pcf-start has probably changed shape. Leave the harness alone and use the unit " +
        "tests (npm test) for lookup object shapes instead.",
    );
    process.exit(1);
  }
}

if (!existsSync(backupPath)) copyFileSync(harnessPath, backupPath);

source = source.replace(CONVERT_ANCHOR, CONVERT_PATCH).replace(FORMAT_ANCHOR, FORMAT_PATCH);
writeFileSync(harnessPath, source, "utf8");

console.log(
  [
    "harness patched.",
    `  backup: ${backupPath}`,
    "",
    "Lookup.* columns now behave like Dataverse:",
    "  getValue()          -> { id, name, entityType }   (array when the cell contains ';')",
    "  getFormattedValue() -> the name, or names joined with ', '",
    "",
    "Restart npm start to pick it up. Undo with --restore; npm install also reverts it.",
  ].join("\n"),
);
