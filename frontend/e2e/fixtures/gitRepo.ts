import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type FixtureRepo = {
  repoPath: string;
  packageName: string;
  modifyTrackedFiles: () => void;
  cleanup: () => void;
};

function runGit(args: string[], cwd: string) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
  });
}

/**
 * Create a clean, deterministic temporary Python Git repository with
 * classes, functions, relative imports, calls, instantiations, and an isolated node.
 */
export function createFixtureRepo(): FixtureRepo {
  const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), "tracegraph-e2e-repo-"));
  const pkgDir = path.join(repoPath, "app_pkg");
  fs.mkdirSync(pkgDir, { recursive: true });

  fs.writeFileSync(path.join(pkgDir, "__init__.py"), '"""Fixture package."""\n', "utf8");

  fs.writeFileSync(
    path.join(pkgDir, "models.py"),
    [
      "class Order:",
      "    def total(self) -> int:",
      "        return 42",
      "",
    ].join("\n"),
    "utf8",
  );

  fs.writeFileSync(
    path.join(pkgDir, "service.py"),
    [
      "from .models import Order",
      "",
      "",
      "def validate_order(order: Order) -> bool:",
      "    return order.total() > 0",
      "",
      "",
      "def process_order() -> bool:",
      "    order = Order()",
      "    return validate_order(order)",
      "",
    ].join("\n"),
    "utf8",
  );

  fs.writeFileSync(
    path.join(pkgDir, "api.py"),
    [
      "from .service import process_order",
      "",
      "",
      "def handle_request() -> bool:",
      "    return process_order()",
      "",
    ].join("\n"),
    "utf8",
  );

  fs.writeFileSync(
    path.join(pkgDir, "standalone.py"),
    [
      "def isolated_helper() -> str:",
      '    return "ok"',
      "",
    ].join("\n"),
    "utf8",
  );

  fs.writeFileSync(path.join(repoPath, "README.md"), "# E2E Fixture\n", "utf8");

  runGit(["init"], repoPath);
  runGit(["config", "user.name", "Tracegraph E2E"], repoPath);
  runGit(["config", "user.email", "e2e@example.com"], repoPath);
  runGit(["add", "."], repoPath);
  runGit(["commit", "-m", "Initial fixture commit"], repoPath);

  return {
    repoPath,
    packageName: "app_pkg",
    modifyTrackedFiles: () => {
      fs.writeFileSync(
        path.join(pkgDir, "models.py"),
        [
          "class Order:",
          "    def total(self) -> int:",
          "        return 99",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(path.join(repoPath, "README.md"), "# E2E Fixture Updated\n", "utf8");
    },
    cleanup: () => {
      fs.rmSync(repoPath, { recursive: true, force: true });
    },
  };
}
