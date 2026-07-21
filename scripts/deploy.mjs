#!/usr/bin/env node
// Builds the solution and imports it. Orchestrated here rather than as a chain of shell
// commands because `&&` is not a valid separator in Windows PowerShell 5.1, so the same
// task line cannot work across the shells VS Code might pick.
//
//   node scripts/deploy.mjs              build both packages, import the managed one
//   node scripts/deploy.mjs --build      build only, no environment contact
//   node scripts/deploy.mjs --unmanaged  import the unmanaged package instead
//
// Managed is the default because that is how the solution is installed in the target
// environment. Dataverse only updates a solution when the modes match, so importing the
// unmanaged package fails until the managed one is uninstalled.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const buildOnly = args.has("--build");
const useUnmanaged = args.has("--unmanaged");

// Target environment. Set PAC_ENVIRONMENT_URL to pin a specific one; leave it unset and the
// import goes to whichever environment `pac auth` already has selected. Deliberately not
// hardcoded — this repo is public, and a baked-in URL would point every clone at one org.
const ENVIRONMENT = process.env.PAC_ENVIRONMENT_URL?.trim() ?? "";
const MANIFEST = "controls/datatable/datatable/ControlManifest.Input.xml";

function run(command, commandArgs) {
  console.log(`\n> ${command} ${commandArgs.join(" ")}`);
  execFileSync(command, commandArgs, {
    cwd: projectRoot,
    stdio: "inherit",
    // pac and dotnet are .cmd shims on Windows, which execFile cannot launch directly.
    shell: process.platform === "win32",
  });
}

function solutionInfo() {
  const xml = readFileSync(join(projectRoot, "src/Other/Solution.xml"), "utf8");
  return {
    uniqueName: /<UniqueName>([^<]+)<\/UniqueName>/.exec(xml)[1].trim(),
    version: /<Version>([^<]+)<\/Version>/.exec(xml)[1].trim(),
  };
}

run("node", ["scripts/bump-pcf-manifest-version.mjs", MANIFEST]);
// With no URL configured, skip the select and let the active pac auth profile stand.
if (!buildOnly && ENVIRONMENT) run("pac", ["env", "select", "--environment", ENVIRONMENT]);
run("node", ["scripts/bump-solution-version.mjs"]);
run("dotnet", ["build", "powermaster.cdsproj", "-c", "Release"]);
run("node", ["scripts/name-solution-artifacts.mjs", "."]);

const { uniqueName, version } = solutionInfo();
const suffix = useUnmanaged ? "unmanaged" : "managed";
const packagePath = join("bin", "Release", `${uniqueName}_${version}-${suffix}.zip`);

if (!existsSync(join(projectRoot, packagePath))) {
  console.error(`\nExpected package not found: ${packagePath}`);
  process.exit(1);
}

if (buildOnly) {
  console.log(`\nBuilt ${uniqueName} ${version}. Nothing imported (--build).`);
  process.exit(0);
}

console.log(`\nImporting ${suffix} package: ${packagePath}`);

// `pac solution import` exits 0 even when the import fails — it reports the failure on
// stdout and nothing else. Capture the output and read it, or this script would announce a
// successful deployment that never happened.
const result = spawnSync(
  "pac",
  ["solution", "import", "--path", packagePath, "--publish-changes"],
  { cwd: projectRoot, encoding: "utf8", shell: process.platform === "win32" },
);

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
process.stdout.write(output);

const failed =
  result.status !== 0 || /\b(Error|FAILURE|failed)\b/i.test(output) || !!result.error;
if (failed) {
  console.error(`\nImport FAILED for ${uniqueName} ${version} (${suffix}).`);
  process.exit(1);
}
console.log(`\nImported ${uniqueName} ${version} (${suffix}).`);
