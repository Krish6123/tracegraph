import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

function resolvePythonExecutable(): string {
  if (process.env.TRACEGRAPH_PYTHON) return process.env.TRACEGRAPH_PYTHON;
  const winVenv = path.resolve("..", ".venv", "Scripts", "python.exe");
  if (fs.existsSync(winVenv)) return winVenv;
  const posixVenv = path.resolve("..", ".venv", "bin", "python");
  if (fs.existsSync(posixVenv)) return posixVenv;
  return process.platform === "win32" ? "python" : "python3";
}

const E2E_BACKEND_PORT = process.env.E2E_BACKEND_PORT || "8100";
const E2E_FRONTEND_PORT = process.env.E2E_FRONTEND_PORT || "4173";
const pythonExe = resolvePythonExecutable();
const e2eDbPath = (process.env.TRACEGRAPH_E2E_DB_PATH ||= path
  .join(os.tmpdir(), `tracegraph-e2e-${E2E_BACKEND_PORT}-${Date.now()}.db`)
  .replace(/\\/g, "/"));

export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["html", { open: "never" }], ["list"]],
  use: {
    baseURL: `http://127.0.0.1:${E2E_FRONTEND_PORT}`,
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: `"${pythonExe}" -m uvicorn app.main:app --host 127.0.0.1 --port ${E2E_BACKEND_PORT}`,
      cwd: path.resolve(".."),
      url: `http://127.0.0.1:${E2E_BACKEND_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        DATABASE_URL: `sqlite:///${e2eDbPath}`,
      },
    },
    {
      command: `npx vite --host 127.0.0.1 --port ${E2E_FRONTEND_PORT} --strictPort`,
      cwd: path.resolve("."),
      url: `http://127.0.0.1:${E2E_FRONTEND_PORT}`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        TRACEGRAPH_API_TARGET: `http://127.0.0.1:${E2E_BACKEND_PORT}`,
      },
    },
  ],
});
