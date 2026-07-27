#!/usr/bin/env node
// Blocks environment-specific identifiers from entering a public repo.
//
//   node scripts/check-secrets.mjs           scan files staged for commit
//   node scripts/check-secrets.mjs --all     scan every tracked file
//
// Wired in as a pre-commit hook by scripts/install-hooks.mjs. The org URL was committed
// twice before this existed — once hardcoded in deploy.mjs, once written into AGENTS.md as
// a note about which environment was authenticated — so the guard is mechanical rather than
// a convention to remember.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const scanAll = process.argv.includes("--all");

// Each rule is deliberately narrow: a broad "looks like a URL" pattern would fire on the
// placeholder examples the docs are supposed to contain.
const RULES = [
  {
    name: "Dataverse org URL",
    // org<hex>.crm<n>.dynamics.com — the real environment host.
    pattern: /\borg[0-9a-f]{6,}\.crm\d*\.dynamics\.com/gi,
    fix: "Use https://<your-org>.crm.dynamics.com/ in docs, or PAC_ENVIRONMENT_URL in scripts.",
  },
  {
    name: "Dataverse environment host",
    // Any concrete *.crm*.dynamics.com that is not the documented placeholder.
    pattern: /\b(?!<your-org>)[a-z0-9][a-z0-9-]*\.crm\d*\.dynamics\.com/gi,
    fix: "Replace the host with <your-org>.",
  },
  {
    name: "Tenant / user principal",
    pattern: /\b[a-z0-9._%+-]+@[a-z0-9-]+\.onmicrosoft\.com\b/gi,
    fix: "Remove the account name; it identifies the tenant.",
  },
  {
    name: "Client secret assignment",
    pattern: /\b(client_?secret|clientsecret)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
    fix: "Move it to .env, which is gitignored.",
  },
  {
    name: "Bearer token",
    pattern: /\bBearer\s+ey[A-Za-z0-9._-]{20,}/g,
    fix: "Never commit a token; they are short-lived but still credentials.",
  },
];

// Binary and lock files are noise: a false positive in a 40k-line lockfile helps nobody.
const SKIP = /(^|\/)(node_modules|bin|obj|dist)\/|\.(zip|png|jpg|jpeg|gif|ico|woff2?|ttf|map)$|package-lock\.json$/i;

function stagedFiles() {
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACM"], {
    encoding: "utf8",
  });
  return out.split("\n").filter(Boolean);
}

function trackedFiles() {
  return execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

const files = (scanAll ? trackedFiles() : stagedFiles()).filter((f) => !SKIP.test(f));
const findings = [];

for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue; // Deleted, or not readable as text.
  }
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      const line = text.slice(0, match.index).split("\n").length;
      findings.push({ file, line, rule: rule.name, value: match[0], fix: rule.fix });
    }
  }
}

if (findings.length === 0) {
  if (scanAll) console.log(`check-secrets: clean (${files.length} tracked files scanned)`);
  process.exit(0);
}

console.error("\ncheck-secrets: environment-specific values found\n");
for (const f of findings) {
  console.error(`  ${f.file}:${f.line}`);
  console.error(`    ${f.rule}: ${f.value}`);
  console.error(`    ${f.fix}\n`);
}
console.error("This repo is public. Fix the above, or re-run with --no-verify if it is a");
console.error("false positive worth allowing.\n");
process.exit(1);
