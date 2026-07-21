#!/usr/bin/env node
// Bumps the PCF control manifest version and stamps the display name
// as `datatable (vX.Y.Z)` so post-import freshness is visually verifiable.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const targetArg = process.argv[2];
if (!targetArg) {
  console.error("Usage: node bump-pcf-manifest-version.mjs <ControlManifest.Input.xml>");
  process.exit(1);
}

const manifestPath = resolve(process.cwd(), targetArg);
let xml = readFileSync(manifestPath, "utf8");

const versionRegex = /(<control\b[^>]*\bversion=")([^"]+)(")/;
const versionMatch = versionRegex.exec(xml);
if (!versionMatch) {
  console.error(`Could not find a version attribute on <control> in ${manifestPath}`);
  process.exit(1);
}

const oldVersion = versionMatch[2];
const segments = oldVersion.split(".").map((s) => Number(s));
if (segments.some((n) => Number.isNaN(n)) || segments.length === 0) {
  console.error(`Version "${oldVersion}" is not a numeric dotted version.`);
  process.exit(1);
}
segments[segments.length - 1] += 1;
const newVersion = segments.join(".");

xml = xml.replace(versionRegex, `$1${newVersion}$3`);

const displayRegex = /(<control\b[^>]*\bdisplay-name-key=")([^"]+)(")/;
const displayMatch = displayRegex.exec(xml);
if (displayMatch) {
  const baseDisplayName = displayMatch[2].replace(/\s*\(v[0-9.]+\)\s*$/, "").trim();
  const newDisplayName = `${baseDisplayName} (v${newVersion})`;
  xml = xml.replace(displayRegex, `$1${newDisplayName}$3`);
}

writeFileSync(manifestPath, xml);
console.log(`Bumped ${manifestPath}: ${oldVersion} -> ${newVersion}`);
