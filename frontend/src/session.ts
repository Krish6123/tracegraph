import type { Entity } from "./api";
import type { Screen } from "./components/Shell";

export const SESSION_STORAGE_KEY = "tracegraph.workspace.session.v1";

export type WorkspaceSessionSnapshot = {
  analysisId: string;
  repoPath: string;
  screen: Screen;
  selectedId: string;
  graphSelectedId: string;
};

const VALID_SCREENS = new Set<Screen>([
  "Repository",
  "Overview",
  "Graph",
  "Impact",
  "Git Changes",
]);

export function loadWorkspaceSession(
  storage: Pick<Storage, "getItem"> | null = typeof window !== "undefined" ? window.sessionStorage : null,
): WorkspaceSessionSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkspaceSessionSnapshot>;
    if (!parsed || typeof parsed.analysisId !== "string" || !parsed.analysisId.trim()) {
      return null;
    }
    const screen: Screen =
      parsed.screen && VALID_SCREENS.has(parsed.screen) ? parsed.screen : "Overview";
    return {
      analysisId: parsed.analysisId,
      repoPath: typeof parsed.repoPath === "string" ? parsed.repoPath : "",
      screen,
      selectedId: typeof parsed.selectedId === "string" ? parsed.selectedId : "",
      graphSelectedId: typeof parsed.graphSelectedId === "string" ? parsed.graphSelectedId : "",
    };
  } catch {
    return null;
  }
}

export function saveWorkspaceSession(
  snapshot: WorkspaceSessionSnapshot,
  storage: Pick<Storage, "setItem"> | null = typeof window !== "undefined" ? window.sessionStorage : null,
): void {
  if (!storage || !snapshot.analysisId.trim()) return;
  try {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota / privacy mode storage restrictions cleanly
  }
}

export function clearWorkspaceSession(
  storage: Pick<Storage, "removeItem"> | null = typeof window !== "undefined" ? window.sessionStorage : null,
): void {
  if (!storage) return;
  try {
    storage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage access errors cleanly
  }
}

/**
 * Validate a restored or preferred entity ID against the loaded repository entity list.
 * Returns "" if invalid rather than leaking stale IDs from another repository.
 */
export function resolveEntitySelection(
  candidateId: string,
  entities: Entity[],
): string {
  if (!candidateId) return "";
  return entities.some((e) => e.id === candidateId) ? candidateId : "";
}
