import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));

function sourcesMatching(pattern: RegExp): string[] {
  return readdirSync(root)
    .filter((name) => name.startsWith("rain-") && existsSync(join(root, name, "src")))
    .flatMap((pkg) =>
      readdirSync(join(root, pkg, "src"), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => `${pkg}/src/${file.replaceAll("\\", "/")}`),
    )
    .filter((path) => pattern.test(readFileSync(join(root, path), "utf8")))
    .sort();
}

describe("source scan", () => {
  it("sends requests from the rain-api client and the JSON-RPC client only", () => {
    expect(
      sourcesMatching(
        /\bfetch\s*\(|\.fetch\b|[:=(,?]\s*fetch\b|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|sendBeacon|\bcreateSolanaRpc\w*\s*\(|\bcreateDefaultRpcTransport\s*\(/,
      ),
    ).toEqual(["rain-turnkey-web/src/managed/RainApiAuthBackend.ts"]);
    expect(sourcesMatching(/\b(http|webSocket)\s*\(/)).toEqual([
      "rain-core-web/src/services/chain-reader/JsonRpcClient.ts",
    ]);
  });

  it("checks an address by shape alone in the chain reader only", () => {
    expect(sourcesMatching(/\bisEvmAddress\(/)).toEqual([
      "rain-core-web/src/services/chain-reader/EvmChainReader.ts",
      "rain-core-web/src/utils/hex.ts",
    ]);
  });
});
