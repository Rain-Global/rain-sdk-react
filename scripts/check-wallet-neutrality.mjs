#!/usr/bin/env node
// Fails when @rainxyz/wallet's published types reach a wallet vendor: no import of
// `@turnkey/*` or `@rainxyz/turnkey*`, and no Turnkey-named type outside doc comments.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../rain-wallet-web/dist/", import.meta.url).pathname;
const FORBIDDEN_SPECIFIER = /^(@turnkey\/|@rainxyz\/turnkey(\/|$))/;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

let files;
try {
  files = readdirSync(dist).filter((name) => /\.d\.(c|m)?ts$/.test(name));
} catch {
  console.error(`check-wallet-neutrality: ${dist} is missing; run \`pnpm build\` first.`);
  process.exit(1);
}
if (files.length === 0) {
  console.error("check-wallet-neutrality: no declaration files found; run `pnpm build` first.");
  process.exit(1);
}

const violations = [];
for (const name of files) {
  const source = readFileSync(join(dist, name), "utf8");
  for (const [, specifier] of source.matchAll(SPECIFIER)) {
    if (FORBIDDEN_SPECIFIER.test(specifier)) violations.push(`${name}: imports "${specifier}"`);
  }
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const [identifier] of code.matchAll(/\bTurnkey\w*/g)) {
    violations.push(`${name}: names "${identifier}"`);
  }
}

if (violations.length > 0) {
  console.error("@rainxyz/wallet leaks a vendor into its public types:");
  for (const violation of new Set(violations)) console.error(`  ${violation}`);
  process.exit(1);
}
console.log(`check-wallet-neutrality: ${files.length} declaration file(s) are vendor-neutral.`);
