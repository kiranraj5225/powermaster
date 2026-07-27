#!/usr/bin/env node
// Installs the repo's git hooks. Run once per clone:
//
//   node scripts/install-hooks.mjs
//
// Hooks live in .git/hooks, which git does not track, so a clone starts without them —
// hence an explicit installer rather than a file that would just be ignored.

import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hooksDir = join(projectRoot, ".git", "hooks");

if (!existsSync(join(projectRoot, ".git"))) {
  console.error("Not a git repository — nothing to install.");
  process.exit(1);
}
mkdirSync(hooksDir, { recursive: true });

const preCommit = `#!/bin/sh
# Managed by scripts/install-hooks.mjs — re-run it to update.
node scripts/check-secrets.mjs || exit 1
`;

const path = join(hooksDir, "pre-commit");
writeFileSync(path, preCommit, "utf8");
try {
  chmodSync(path, 0o755);
} catch {
  // Windows ignores the mode; git for Windows runs the hook through sh regardless.
}

console.log(`Installed pre-commit hook: ${path}`);
console.log("It blocks commits containing a Dataverse org URL, tenant account or secret.");
