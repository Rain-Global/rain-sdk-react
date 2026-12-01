import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@rainxyz\/core$/, replacement: src("./rain-core-web/src/index.ts") },
      { find: /^@rainxyz\/core\/adapter$/, replacement: src("./rain-core-web/src/adapter.ts") },
      { find: /^@rainxyz\/turnkey$/, replacement: src("./rain-turnkey-web/src/index.ts") },
      { find: /^@rainxyz\/turnkey\/internal$/, replacement: src("./rain-turnkey-web/src/internal.ts") },
      { find: /^@rainxyz\/wallet$/, replacement: src("./rain-wallet-web/src/index.ts") },
      { find: /^@rainxyz\/portal$/, replacement: src("./rain-portal-web/src/index.ts") },
      { find: /^@rainxyz\/privy$/, replacement: src("./rain-privy-web/src/index.ts") },
      { find: /^@rainxyz\/react$/, replacement: src("./rain-react/src/index.ts") },
    ],
  },
  test: {
    include: ["rain-*/test/**/*.test.{ts,tsx}"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["rain-*/src/**"],
      reporter: ["text-summary", "lcov"],
    },
  },
});
