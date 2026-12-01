#!/usr/bin/env node
// Imports every published entry point in plain Node, with no DOM globals, the way an SSR framework
// evaluates them on the server. A module that touches `window`, `document`, `indexedDB`
// or `localStorage` at import time fails here.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("..", import.meta.url).pathname;
const PACKAGES = [
  "rain-core-web",
  "rain-turnkey-web",
  "rain-wallet-web",
  "rain-portal-web",
  "rain-privy-web",
  "rain-react",
];

for (const name of ["window", "document", "indexedDB", "localStorage"]) {
  if (name in globalThis) {
    console.error(`ssr-smoke: ${name} is defined; run under plain Node.`);
    process.exit(1);
  }
}

let failures = 0;
let entries = 0;
for (const pkg of PACKAGES) {
  const manifestPath = join(root, pkg, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
    const file = typeof target === "string" ? target : target.import;
    if (!file?.endsWith(".js")) continue;
    entries += 1;
    const specifier = subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`;
    try {
      const module = await import(pathToFileURL(join(dirname(manifestPath), file)).href);
      if (Object.keys(module).length === 0) throw new Error("exports nothing");
      console.log(`ok   ${specifier}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${specifier}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

if (entries === 0) {
  console.error("ssr-smoke: no built entry points found; run `pnpm build` first.");
  process.exit(1);
}
if (failures > 0) process.exit(1);
console.log(`ssr-smoke: ${entries} entry point(s) import cleanly without a DOM.`);
