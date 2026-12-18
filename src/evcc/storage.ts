import { parseWorkspaceJson } from './analytics';
import { createStarterWorkspace } from './starterData';
import type { EvccWorkspace } from './types';

export const EVCC_STORAGE_KEY = 'evcc.nimi.workspace.v1';

export function loadEvccWorkspace(): EvccWorkspace {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createStarterWorkspace();
  }
  try {
    const raw = window.localStorage.getItem(EVCC_STORAGE_KEY);
    if (!raw) return createStarterWorkspace();
    const parsed = parseWorkspaceJson(raw);
    return parsed ?? createStarterWorkspace();
  } catch {
    return createStarterWorkspace();
  }
}

export function saveEvccWorkspace(workspace: EvccWorkspace): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(EVCC_STORAGE_KEY, JSON.stringify(workspace));
  } catch {
    // Ignore storage quota errors in constrained webviews
  }
}
