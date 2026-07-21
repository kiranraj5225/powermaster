#!/usr/bin/env node
// Stamps the built solution zips with the solution name and version, so the artefacts in
// bin/Release identify themselves rather than all being called `powermaster.zip`.
//
//   powermaster.zip          -> powermaster_1.0.27-unmanaged.zip
//   powermaster_managed.zip  -> powermaster_1.0.27-managed.zip
//
// The originals are left in place: MSBuild treats them as its own outputs and will
// overwrite them next build, and `pac solution import` is pointed at the stamped copies.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const outputDir = resolve(projectRoot, process.argv[3] ?? "bin/Release");
const solutionXml = resolve(projectRoot, "src/Other/Solution.xml");

if (!existsSync(solutionXml)) {
  console.error(`Solution.xml not found at ${solutionXml}`);
  process.exit(1);
}

const xml = readFileSync(solutionXml, "utf8");
const uniqueName = /<UniqueName>([^<]+)<\/UniqueName>/.exec(xml)?.[1]?.trim();
const version = /<Version>([^<]+)<\/Version>/.exec(xml)?.[1]?.trim();

if (!uniqueName || !version) {
  console.error("Could not read <UniqueName> and <Version> from Solution.xml");
  process.exit(1);
}

// Clear previously stamped copies so an older version cannot linger and be imported by
// mistake — the unversioned MSBuild outputs are left alone.
const stamped = new RegExp(`^${uniqueName}_.+-(un)?managed\\.zip$`, "i");
for (const file of existsSync(outputDir) ? readdirSync(outputDir) : []) {
  if (stamped.test(file)) unlinkSync(join(outputDir, file));
}

const artifacts = [
  { source: `${uniqueName}.zip`, suffix: "unmanaged" },
  { source: `${uniqueName}_managed.zip`, suffix: "managed" },
];

// bin/ is git-ignored, so the published copies live in dist/ where they can be committed
// and linked from the README.
const distDir = resolve(projectRoot, "dist");
mkdirSync(distDir, { recursive: true });
for (const file of readdirSync(distDir)) {
  if (stamped.test(file)) unlinkSync(join(distDir, file));
}

let failed = false;
for (const { source, suffix } of artifacts) {
  const from = join(outputDir, source);
  const target = `${uniqueName}_${version}-${suffix}.zip`;
  if (!existsSync(from)) {
    console.error(`Missing ${suffix} package: expected ${from}`);
    failed = true;
    continue;
  }
  copyFileSync(from, join(outputDir, target));
  copyFileSync(from, join(distDir, target));
  console.log(`${suffix.padEnd(9)} -> ${target}  (bin/Release + dist)`);
}

if (failed) {
  console.error(
    "Set <SolutionPackageType>Both</SolutionPackageType> in the .cdsproj to emit both packages.",
  );
  process.exit(1);
}

// Consumed by the import step so it always picks up the file just built.
console.log(`UNMANAGED_PACKAGE=${join(outputDir, `${uniqueName}_${version}-unmanaged.zip`)}`);
