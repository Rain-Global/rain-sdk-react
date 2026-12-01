import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const packages = [
  "rain-core-web",
  "rain-turnkey-web",
  "rain-wallet-web",
  "rain-portal-web",
  "rain-privy-web",
  "rain-react",
];
const repositoryUrl = "https://github.com/Rain-Global/rain-sdk-react.git";
if (!process.argv[2]) {
  console.error("Usage: node scripts/pack-release.mjs <output folder outside the repository>");
  process.exit(2);
}
const root = new URL("..", import.meta.url).pathname;
const out = resolve(process.argv[2]);
const insideRepository = relative(root, out);
if (
  !(insideRepository === ".." || insideRepository.startsWith(`..${sep}`)) &&
  !isAbsolute(insideRepository)
) {
  console.error(`${out} is inside the repository; pass a folder outside it`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const errors = [];
const order = [];
let releaseVersion;

for (const dir of packages) {
  const { name, version } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
  releaseVersion ??= version;
  if (version !== releaseVersion) errors.push(`${name} is at ${version}, not ${releaseVersion}`);

  execFileSync("pnpm", ["pack", "--pack-destination", out], {
    cwd: join(root, dir),
    stdio: ["ignore", "ignore", "inherit"],
  });
  const tarball = join(out, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);

  const files = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trim().split("\n");
  for (const required of [
    "package/package.json",
    "package/LICENSE",
    "package/README.md",
    "package/dist/index.js",
  ]) {
    if (!files.includes(required)) errors.push(`${name}: ${required} is missing`);
  }
  for (const file of files) {
    if (!/^package\/(dist\/.+|LICENSE|README\.md|package\.json)$/.test(file))
      errors.push(`${name}: ships ${file}`);
  }

  const manifest = JSON.parse(
    execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }),
  );
  for (const [dep, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if (range.startsWith("workspace:")) errors.push(`${name}: ${dep} is still ${range}`);
    if (dep.startsWith("@rainxyz/") && range !== releaseVersion)
      errors.push(`${name}: ${dep} is ${range}, not ${releaseVersion}`);
  }
  if (manifest.repository?.url !== repositoryUrl)
    errors.push(`${name}: repository.url is ${manifest.repository?.url}`);
  if (
    manifest.scripts &&
    Object.keys(manifest.scripts).some((s) => /^(pre|post)?install$|^prepare$/.test(s))
  ) {
    errors.push(`${name}: ships an install script`);
  }

  order.push(`${basename(tarball)}\t${name}\t${version}`);
}

if (errors.length > 0) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
writeFileSync(join(out, "publish-order.txt"), `${order.join("\n")}\n`);
console.log(`Packed ${order.length} packages at ${releaseVersion} into ${out}`);
