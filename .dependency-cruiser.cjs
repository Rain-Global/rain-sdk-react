/** @type {import('dependency-cruiser').IConfiguration} */
const vendors = {
  turnkey: "^@turnkey/",
  portal: "^@portal-hq/",
  privy: "^@privy-io/",
};

module.exports = {
  forbidden: [
    {
      name: "core-is-vendor-free",
      comment: "@rainxyz/core must not resolve any wallet vendor SDK.",
      severity: "error",
      from: { path: "^rain-core-web/" },
      to: { path: Object.values(vendors).join("|"), dependencyTypesNot: ["type-only"] },
    },
    {
      name: "core-imports-no-adapter",
      severity: "error",
      from: { path: "^rain-core-web/" },
      to: { path: "^rain-(turnkey|wallet|portal|privy)-web/|^@rainxyz/(turnkey|wallet|portal|privy|react)" },
    },
    {
      name: "turnkey-adapter-isolated",
      severity: "error",
      from: { path: "^rain-turnkey-web/" },
      to: { path: `${vendors.portal}|${vendors.privy}` },
    },
    {
      name: "portal-adapter-isolated",
      severity: "error",
      from: { path: "^rain-portal-web/" },
      to: { path: `${vendors.turnkey}|${vendors.privy}` },
    },
    {
      name: "privy-adapter-isolated",
      severity: "error",
      from: { path: "^rain-privy-web/" },
      to: { path: `${vendors.turnkey}|${vendors.portal}` },
    },
    {
      name: "wallet-reaches-turnkey-only-through-internal",
      comment: "@rainxyz/wallet talks to the managed Turnkey surface only via @rainxyz/turnkey/internal.",
      severity: "error",
      from: { path: "^rain-wallet-web/" },
      to: { path: `${vendors.portal}|${vendors.privy}|${vendors.turnkey}` },
    },
    {
      name: "react-is-vendor-free",
      severity: "error",
      from: { path: "^rain-react/" },
      to: { path: Object.values(vendors).join("|") },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
    },
  },
};
