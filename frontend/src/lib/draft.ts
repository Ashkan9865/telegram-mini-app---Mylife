import { useEffect, useRef } from "react";
import { setClosingConfirmation } from "./telegram";

// Versioned localStorage drafts (Phase 2): a half-filled form survives tab
// switches, Mini App close, and WebView reloads. Drafts older than 7 days
// are discarded so stale values never resurrect.
const PREFIX = "mylife-draft-v1:";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredDraft<T> {
  v: 1;
  ts: number;
  data: T;
}

// Registry of currently-dirty forms -> drives Telegram closing confirmation.
const dirtyForms = new Set<string>();

function refreshClosingConfirmation(): void {
  setClosingConfirmation(dirtyForms.size > 0);
}

export function loadDraft<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft<T>;
    if (parsed.v !== 1 || typeof parsed.ts !== "number" || Date.now() - parsed.ts > MAX_AGE_MS) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {}
  dirtyForms.delete(key);
  refreshClosingConfirmation();
}

/**
 * Persists `snapshot` whenever `dirty` is true; removes the draft when clean.
 * `restore` is called once on mount with the stored draft (if any).
 * Returns a `clear` fn to call after a successful save.
 */
export function useFormDraft<T extends Record<string, unknown>>(
  key: string,
  snapshot: T,
  dirty: boolean,
  restore: (draft: T) => void
): () => void {
  const restoredRef = useRef(false);
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const draft = loadDraft<T>(key);
    if (draft) restoreRef.current(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const snapshotJson = JSON.stringify(snapshot);
  useEffect(() => {
    if (!restoredRef.current) return;
    try {
      if (dirty) {
        const stored: StoredDraft<T> = { v: 1, ts: Date.now(), data: JSON.parse(snapshotJson) as T };
        localStorage.setItem(PREFIX + key, JSON.stringify(stored));
        dirtyForms.add(key);
      } else {
        localStorage.removeItem(PREFIX + key);
        dirtyForms.delete(key);
      }
    } catch {}
    refreshClosingConfirmation();
  }, [key, snapshotJson, dirty]);

  useEffect(() => {
    return () => {
      // Unmount (tab switch): keep the stored draft, but this form no longer
      // blocks closing; the draft itself is already persisted.
      dirtyForms.delete(key);
      refreshClosingConfirmation();
    };
  }, [key]);

  return () => clearDraft(key);
}
