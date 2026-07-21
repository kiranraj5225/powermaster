#!/usr/bin/env node
// Increments the last segment of <Version> in the solution manifest.
//
// This replaces `pac solution version --strategy Solution`, which crashes with a
// LibGit2SharpException once the project sits inside a git repository — it probes for git
// metadata whatever strategy it is given, and takes the whole command down with it. The
// failure is silent in a build chain: pac dies, the version stays put, and every subsequent
// package is emitted under a version that no longer moves.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const solutionPath = resolve(projectRoot, process.argv[2] ?? "src/Other/Solution.xml");

let xml = readFileSync(solutionPath, "utf8");

const versionRegex = /(<Version>)([^<]+)(<\/Version>)/;
const match = versionRegex.exec(xml);
if (!match) {
  console.error(`Could not find <Version> in ${solutionPath}`);
  process.exit(1);
}

const oldVersion = match[2].trim();
const segments = oldVersion.split(".");
const last = Number(segments[segments.length - 1]);
if (!Number.isInteger(last)) {
  console.error(`Version "${oldVersion}" does not end in an integer segment.`);
  process.exit(1);
}

segments[segments.length - 1] = String(last + 1);
const newVersion = segments.join(".");

xml = xml.replace(versionRegex, `$1${newVersion}$3`);
writeFileSync(solutionPath, xml);
console.log(`Solution version: ${oldVersion} -> ${newVersion}`);
