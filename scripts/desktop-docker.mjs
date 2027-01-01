// Builds the desktop app in Docker for one OS/architecture, or all of them, and copies the installers to
// release/<target>/. See docker/desktop.Dockerfile.
//
//   node scripts/desktop-docker.mjs linux-amd64 | linux-arm64 | windows-x64 | rust-test | all
//
// linux-arm64 on an x64 machine runs under QEMU emulation (docker run --privileged --rm tonistiigi/binfmt
// --install arm64 once) and is slow; CI builds it on an arm64 runner instead.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const TARGETS = {
  "linux-amd64": { stage: "linux-out", platform: "linux/amd64" },
  "linux-arm64": { stage: "linux-out", platform: "linux/arm64" },
  "windows-x64": { stage: "windows-out", platform: "linux/amd64" },
  "rust-test": { stage: "rust-test", platform: "linux/amd64", noOutput: true },
};

const wanted = process.argv[2];
const names = wanted === "all" ? ["linux-amd64", "windows-x64", "linux-arm64"] : [wanted];
if (!names.every((name) => name in TARGETS)) {
  console.error(`Usage: node scripts/desktop-docker.mjs <${[...Object.keys(TARGETS), "all"].join(" | ")}>`);
  process.exit(2);
}

for (const name of names) {
  const { stage, platform, noOutput } = TARGETS[name];
  const args = [
    "buildx", "build",
    "-f", "docker/desktop.Dockerfile",
    "--target", stage,
    "--platform", platform,
    ...(noOutput ? ["--progress", "plain", "--output", "type=cacheonly"] : ["--output", `type=local,dest=release/${name}`]),
    ".",
  ];
  console.log(`\n== ${name}: docker ${args.join(" ")}\n`);
  const result = spawnSync("docker", args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`\n${name} failed (exit ${result.status ?? result.signal}).`);
    process.exit(result.status ?? 1);
  }
  if (!noOutput) console.log(`\n${name}: installers in release/${name}/`);
}
