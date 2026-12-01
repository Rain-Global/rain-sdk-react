#!/usr/bin/env node
// Pins each entry point's public surface in `<package>/api/<entry>.api.md`. Without `--local`
// the run fails when a report is stale; with it, the reports are rewritten for committing.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";

const root = new URL("..", import.meta.url).pathname;
const local = process.argv.includes("--local");
const PACKAGES = [
  "rain-core-web",
  "rain-turnkey-web",
  "rain-wallet-web",
  "rain-portal-web",
  "rain-privy-web",
  "rain-react",
];

let failed = false;
for (const pkg of PACKAGES) {
  const folder = join(root, pkg);
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
    if (typeof target === "string" || !target.types) continue;
    const entry = subpath === "." ? "index" : subpath.slice(2);
    mkdirSync(join(folder, "api"), { recursive: true });
    const config = ExtractorConfig.prepare({
      configObject: {
        projectFolder: folder,
        mainEntryPointFilePath: join(folder, target.types),
        compiler: {
          overrideTsconfig: {
            compilerOptions: {
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "Bundler",
              lib: ["ES2023", "DOM"],
              strict: true,
              skipLibCheck: true,
            },
            files: [join(folder, target.types)],
          },
        },
        apiReport: {
          enabled: true,
          reportFileName: `${entry}.api.md`,
          reportFolder: join(folder, "api"),
          reportTempFolder: join(folder, "node_modules/.api-report"),
        },
        docModel: { enabled: false },
        dtsRollup: { enabled: false },
        tsdocMetadata: { enabled: false },
        messages: {
          compilerMessageReporting: { default: { logLevel: "warning" } },
          extractorMessageReporting: {
            default: { logLevel: "none" },
            "ae-missing-release-tag": { logLevel: "none" },
          },
          tsdocMessageReporting: { default: { logLevel: "none" } },
        },
      },
      configObjectFullPath: join(folder, "api-extractor.json"),
      packageJsonFullPath: join(folder, "package.json"),
    });
    const result = Extractor.invoke(config, { localBuild: local, showVerboseMessages: false });
    const label = subpath === "." ? manifest.name : `${manifest.name}/${entry}`;
    if (result.succeeded) {
      console.log(`ok   ${label}`);
    } else {
      failed = true;
      console.error(
        `FAIL ${label}: ${result.errorCount > 0 ? `${result.errorCount} error(s)` : "API report changed; run `pnpm api:update` and commit"}`,
      );
    }
  }
}
if (failed) process.exit(1);
