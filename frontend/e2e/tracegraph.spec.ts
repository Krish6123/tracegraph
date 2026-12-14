import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createFixtureRepo, type FixtureRepo } from "./fixtures/gitRepo";

async function analyzeRepositoryThroughUI(page: Page, repoPath: string) {
  const pathInput = page.getByLabel(/Local Directory Path/i);
  await pathInput.fill(repoPath);

  const summaryResponsePromise = page.waitForResponse(
    (res) =>
      /\/api\/analysis\/[^/?]+$/.test(res.url()) &&
      res.request().method() === "GET" &&
      res.status() === 200,
  );

  await page.getByRole("button", { name: /Analyze repository/i }).click();
  const summaryResponse = await summaryResponsePromise;
  const summary = (await summaryResponse.json()) as {
    analysis_id: string;
    repository_path: string;
    total_entities: number;
    total_relationships: number;
    packages?: string[] | null;
    commit_hash?: string | null;
  };

  const repoName = path.basename(repoPath);
  await expect(page.getByRole("heading", { name: repoName })).toBeVisible();
  return summary;
}

test.describe("Tracegraph end-to-end workflows", () => {
  let activeFixture: FixtureRepo | null = null;

  test.afterEach(() => {
    if (activeFixture) {
      activeFixture.cleanup();
      activeFixture = null;
    }
  });

  test("1. application startup, navigation, and backend health check", async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const failedResponses: string[] = [];

    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto("/");

    await expect(page.getByText("TRACEGRAPH", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Select local repository/i })).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Workspace views" });
    for (const label of ["Repository", "Overview", "Graph", "Impact", "Git Changes"]) {
      await expect(nav.getByRole("button", { name: label, exact: true })).toBeVisible();
    }

    const health = await page.request.get("/api/health");
    expect(health.status()).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });

  test("2. repository analysis, overview metrics accuracy, and navigation", async ({ page }) => {
    activeFixture = createFixtureRepo();
    await page.goto("/");

    const summary = await analyzeRepositoryThroughUI(page, activeFixture.repoPath);
    expect(summary.total_entities).toBeGreaterThanOrEqual(9);
    expect(summary.total_relationships).toBeGreaterThan(0);

    // Overview metrics reflect the exact backend totals
    await expect(page.getByRole("heading", { name: "Extracted Entities" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Directed Relationships" })).toBeVisible();
    await expect(page.getByText(new RegExp(`${summary.total_entities} entities`))).toBeVisible();
    await expect(page.getByText(new RegExp(`${summary.total_relationships} relationships`))).toBeVisible();
    await expect(page.getByRole("cell", { name: "app_pkg", exact: true })).toBeVisible();

    // Navigate back to Repository and return cleanly to Overview
    const nav = page.getByRole("navigation", { name: "Workspace views" });
    await nav.getByRole("button", { name: "Repository", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Select local repository/i })).toBeVisible();

    await nav.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page.getByRole("heading", { name: path.basename(activeFixture.repoPath) })).toBeVisible();
    await expect(page.getByRole("cell", { name: "app_pkg", exact: true })).toBeVisible();
  });

  test("3. graph entity browsing, search, 1-hop/2-hop switching, and relationship filters", async ({
    page,
  }) => {
    activeFixture = createFixtureRepo();
    await page.goto("/");
    await analyzeRepositoryThroughUI(page, activeFixture.repoPath);

    await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Graph", exact: true }).click();

    await expect(
      page.getByRole("heading", { name: /Select an entity to explore its neighbourhood/i }),
    ).toBeVisible();

    // Browsable entity selector works before typing any search query
    const entitySelect = page.getByLabel("Browse all repository entities");
    await expect(entitySelect.locator('optgroup[label^="Files"] option')).toHaveCount(5);
    await expect(entitySelect.locator('optgroup[label^="Classes"] option')).toHaveCount(1);
    await expect(entitySelect.locator('optgroup[label^="Functions"] option')).toHaveCount(5);

    // Search for a fixture function and jump directly via Enter
    const searchInput = page.getByLabel("Filter entities by name or path");
    await searchInput.fill("process_order");
    await searchInput.press("Enter");

    const canvasStage = page.locator("[data-rendered-nodes]");
    await expect(canvasStage).toHaveAttribute("data-layout-status", "ready");
    const hop1Nodes = Number(await canvasStage.getAttribute("data-rendered-nodes"));
    const edgesAllTypes = Number(await canvasStage.getAttribute("data-rendered-edges"));
    expect(hop1Nodes).toBeGreaterThanOrEqual(3);
    expect(edgesAllTypes).toBeGreaterThanOrEqual(2);

    // Inspector displays selected entity metadata and neighbors
    const inspector = page.getByLabel("Selected entity inspector");
    await expect(inspector.getByRole("heading", { name: "process_order" })).toBeVisible();
    await expect(inspector.getByText(/app_pkg\/service\.py/)).toBeVisible();
    await expect(inspector.getByRole("button", { name: /handle_request/i })).toBeVisible();
    await expect(inspector.getByRole("button", { name: /validate_order/i })).toBeVisible();

    // Switch to 2-hop and verify neighborhood expands or stays valid
    const hop2Button = page.getByRole("button", { name: "2-hop" });
    await hop2Button.click();
    await expect(hop2Button).toHaveAttribute("aria-pressed", "true");
    await expect(canvasStage).toHaveAttribute("data-layout-status", "ready");
    const hop2Nodes = Number(await canvasStage.getAttribute("data-rendered-nodes"));
    expect(hop2Nodes).toBeGreaterThanOrEqual(hop1Nodes);

    await page.getByRole("button", { name: "1-hop" }).click();
    await expect(canvasStage).toHaveAttribute("data-layout-status", "ready");

    // Toggle CONTAINS relationship filter off and verify edge count decreases
    const containsFilter = page.getByRole("button", { name: "CONTAINS", exact: true });
    await expect(containsFilter).toHaveAttribute("aria-pressed", "true");
    await containsFilter.click();
    await expect(containsFilter).toHaveAttribute("aria-pressed", "false");
    const edgesWithoutContains = Number(await canvasStage.getAttribute("data-rendered-edges"));
    expect(edgesWithoutContains).toBeLessThan(edgesAllTypes);

    // Re-enable CONTAINS
    await containsFilter.click();
    await expect(containsFilter).toHaveAttribute("aria-pressed", "true");
  });

  test("4. impact analysis preserves Graph selection and handles empty impact results", async ({ page }) => {
    activeFixture = createFixtureRepo();
    await page.goto("/");
    await analyzeRepositoryThroughUI(page, activeFixture.repoPath);

    await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Graph", exact: true }).click();
    const searchInput = page.getByLabel("Filter entities by name or path");
    await searchInput.fill("validate_order");
    await searchInput.press("Enter");

    const inspector = page.getByLabel("Selected entity inspector");
    await expect(inspector.getByRole("heading", { name: "validate_order" })).toBeVisible();

    await inspector.getByRole("button", { name: /Inspect Impact for validate_order/i }).click();

    await expect(page.getByRole("heading", { name: /validate_order/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Affected Downstream Dependents/i })).toBeVisible();
    await expect(page.getByRole("cell", { name: "app_pkg/service.py · process_order", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "app_pkg/api.py · handle_request", exact: true })).toBeVisible();

    // Switch to isolated function cleanly and verify empty impact messages
    const impactEntitySelect = page.getByLabel("Select entity");
    const isolatedValue = await impactEntitySelect
      .locator("option", { hasText: "isolated_helper" })
      .getAttribute("value");
    expect(isolatedValue).toBeTruthy();
    await impactEntitySelect.selectOption(isolatedValue!);

    await expect(page.getByRole("heading", { name: /isolated_helper/i })).toBeVisible();
    await expect(
      page.getByText("No downstream entities reference this entity along IMPORTS, CALLS, or INSTANTIATES."),
    ).toBeVisible();
    await expect(page.getByText("No direct upstream dependencies.")).toBeVisible();
  });

  test("5. git changes detects modified tracked Python and unmapped non-Python files", async ({ page }) => {
    activeFixture = createFixtureRepo();
    await page.goto("/");
    await analyzeRepositoryThroughUI(page, activeFixture.repoPath);

    activeFixture.modifyTrackedFiles();

    await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Git Changes", exact: true }).click();
    await page.getByRole("button", { name: "Compare changes" }).click();

    await expect(page.getByRole("heading", { name: "Changed Files (2)" })).toBeVisible();
    await expect(page.getByText("1 mapped · 1 unmapped")).toBeVisible();
    await expect(page.getByText("app_pkg/models.py", { exact: true })).toBeVisible();
    await expect(page.getByText("README.md", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Order \(CLASS\)/i })).toBeVisible();
    await expect(page.getByText("No Python entities in the baseline graph belong to this path.")).toBeVisible();
    await expect(page.getByRole("heading", { name: /Potentially Affected Dependents/i })).toBeVisible();
    await expect(page.getByRole("cell", { name: "process_order" })).toBeVisible();
  });

  test("6. refreshing the browser restores active analysis and Graph selection", async ({ page }) => {
    activeFixture = createFixtureRepo();
    await page.goto("/");
    await analyzeRepositoryThroughUI(page, activeFixture.repoPath);

    await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Graph", exact: true }).click();
    const searchInput = page.getByLabel("Filter entities by name or path");
    await searchInput.fill("process_order");
    await searchInput.press("Enter");

    const inspector = page.getByLabel("Selected entity inspector");
    await expect(inspector.getByRole("heading", { name: "process_order" })).toBeVisible();

    await page.reload();

    await expect(page.getByText("No repository analyzed yet")).toHaveCount(0);
    await expect(page.getByText(path.basename(activeFixture.repoPath))).toBeVisible();
    await expect(page.getByLabel("Selected entity inspector").getByRole("heading", { name: "process_order" })).toBeVisible();
    await expect(page.locator("[data-rendered-nodes]")).toHaveAttribute("data-layout-status", "ready");
  });
});
