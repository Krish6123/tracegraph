import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const testsDir = path.resolve("tests");
const testFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => path.join(testsDir, name));

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tracegraph-tests-"));

try {
  const builtFiles = [];
  for (const entry of testFiles) {
    const outFile = path.join(tempDir, path.basename(entry, ".ts") + ".mjs");
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
    });
    fs.writeFileSync(outFile, result.outputFiles[0].text, "utf8");
    builtFiles.push(outFile);
  }

  const testRun = spawnSync(process.execPath, ["--test", ...builtFiles], {
    stdio: "inherit",
  });
  process.exitCode = testRun.status ?? 1;
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
