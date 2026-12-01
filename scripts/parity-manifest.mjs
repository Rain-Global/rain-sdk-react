#!/usr/bin/env node
// Builds `parity/web.json` (error codes plus every exported name and its members, read from the
// API reports) and diffs it against the committed native manifests in `parity/`. With `--write`
// the web manifest is regenerated; without it a stale web manifest or a native mismatch fails.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("..", import.meta.url).pathname;
const parityDir = join(root, "parity");
const write = process.argv.includes("--write");
const PACKAGES = [
  "rain-core-web",
  "rain-turnkey-web",
  "rain-wallet-web",
  "rain-portal-web",
  "rain-privy-web",
  "rain-react",
];
const DECLARATION =
  /^export (?:declare )?(?:abstract )?(class|interface|type|function|const|enum|namespace) (\w+)/;
const MEMBER = /^ {4}(?:static )?(?:readonly )?(?:protected )?(?:get |set )?(\w+)\??[(:<]/;

function surface(report) {
  const names = {};
  let open;
  for (const line of report.split("\n")) {
    const declaration = DECLARATION.exec(line);
    if (declaration) {
      const [, kind, name] = declaration;
      names[name] ??= { kind, members: [] };
      open = line.trimEnd().endsWith("{") ? names[name] : undefined;
      continue;
    }
    if (line.startsWith("}")) {
      open = undefined;
      continue;
    }
    const member = open && MEMBER.exec(line);
    if (member && !open.members.includes(member[1])) open.members.push(member[1]);
  }
  for (const entry of Object.values(names)) entry.members.sort();
  return Object.fromEntries(Object.entries(names).sort(([a], [b]) => a.localeCompare(b)));
}

async function webManifest() {
  const packages = {};
  for (const pkg of PACKAGES) {
    const manifest = JSON.parse(readFileSync(join(root, pkg, "package.json"), "utf8"));
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
      if (typeof target === "string") continue;
      const entry = subpath === "." ? "index" : subpath.slice(2);
      const reportPath = join(root, pkg, "api", `${entry}.api.md`);
      if (!existsSync(reportPath)) throw new Error(`${reportPath} is missing; run \`pnpm api:update\`.`);
      const label = subpath === "." ? manifest.name : `${manifest.name}/${entry}`;
      packages[label] = surface(readFileSync(reportPath, "utf8"));
    }
  }
  const core = await import(pathToFileURL(join(root, "rain-core-web/dist/index.js")).href);
  return { platform: "web", errorCodes: { ...core.RainErrorCode }, packages };
}

const normalize = (name) => name.replaceAll("_", "").toLowerCase();

function diffErrorCodes(web, native) {
  const problems = [];
  const webByName = new Map(Object.entries(web).map(([name, code]) => [normalize(name), code]));
  const nativeByName = new Map(Object.entries(native).map(([name, code]) => [normalize(name), code]));
  for (const [name, code] of webByName) {
    if (!nativeByName.has(name)) problems.push(`${name} (${code}) is web-only`);
    else if (nativeByName.get(name) !== code)
      problems.push(`${name} is ${code} on web, ${nativeByName.get(name)} natively`);
  }
  for (const [name, code] of nativeByName) {
    if (!webByName.has(name)) problems.push(`${name} (${code}) is missing on web`);
  }
  return problems;
}

const web = await webManifest();
const webPath = join(parityDir, "web.json");
const serialized = `${JSON.stringify(web, null, 2)}\n`;
let failed = false;

if (write) {
  writeFileSync(webPath, serialized);
  console.log("parity-manifest: wrote parity/web.json");
} else if (!existsSync(webPath) || readFileSync(webPath, "utf8") !== serialized) {
  failed = true;
  console.error("parity-manifest: parity/web.json is stale; run `pnpm parity:update` and commit.");
}

for (const platform of ["ios", "android"]) {
  const path = join(parityDir, `${platform}.json`);
  if (!existsSync(path)) {
    console.log(`parity-manifest: no parity/${platform}.json; skipping`);
    continue;
  }
  const native = JSON.parse(readFileSync(path, "utf8"));
  const problems = diffErrorCodes(web.errorCodes, native.errorCodes ?? {});
  if (problems.length > 0) {
    failed = true;
    console.error(`parity-manifest: error codes differ from ${platform}:`);
    for (const problem of problems) console.error(`  ${problem}`);
  } else {
    console.log(`parity-manifest: error codes match ${platform}`);
  }
}

if (failed) process.exit(1);
