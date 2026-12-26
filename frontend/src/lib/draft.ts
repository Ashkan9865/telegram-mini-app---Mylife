import { useCallback, useEffect, useRef, useState } from "react";
import { setClosingConfirmation } from "./telegram";

// Versioned localStorage drafts: a half-filled form survives tab switches,
// Mini App close, and WebView reloads. Drafts older than 7 days are
// discarded so stale values never resurrect.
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

export function hasDraft(key: string): boolean {
  return loadDraft(key) !== null;
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {}
  dirtyForms.delete(key);
  refreshClosingConfirmation();
}

export interface DraftHandle {
  /** Call after a successful save. */
  (): void;
  /** Form currently differs from empty and is being persisted. */
  dirty: boolean;
  /** A stored draft was restored into this form on mount. */
  restored: boolean;
}

/**
 * Persists `snapshot` whenever `dirty` is true; removes the draft when
 * clean. `restore` is called once on mount with the stored draft (if any).
 * Returns a callable handle: call it to clear after save; `.dirty` /
 * `.restored` drive the «پیش‌نویس ذخیره شد» indicator.
 * `opts.paused` (e.g. while editing an existing record) leaves any stored
 * new-entry draft untouched instead of overwriting/deleting it.
 */
export function useFormDraft<T extends Record<string, unknown>>(
  key: string,
  snapshot: T,
  dirty: boolean,
  restore: (draft: T) => void,
  opts?: { paused?: boolean }
): DraftHandle {
  const restoredRef = useRef(false);
  const restoredKeyRef = useRef<string | null>(null);
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  const [restored, setRestored] = useState(false);
  const paused = opts?.paused ?? false;

  useEffect(() => {
    // Restore on mount AND whenever the key changes (e.g. exit draft is
    // keyed by trade.id — opening another trade must load ITS draft, C3).
    if (restoredKeyRef.current === key) return;
    restoredKeyRef.current = key;
    restoredRef.current = true;
    const draft = loadDraft<T>(key);
    if (draft) {
      restoreRef.current(draft);
      setRestored(true);
    } else {
      setRestored(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const snapshotJson = JSON.stringify(snapshot);
  useEffect(() => {
    if (!restoredRef.current || paused) return;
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
  }, [key, snapshotJson, dirty, paused]);

  useEffect(() => {
    return () => {
      // Unmount (tab switch): keep the stored draft, but this form no longer
      // blocks closing; the draft itself is already persisted.
      dirtyForms.delete(key);
      refreshClosingConfirmation();
    };
  }, [key]);

  const clear = useCallback(() => {
    clearDraft(key);
    setRestored(false);
  }, [key]);

  return Object.assign(clear, { dirty: dirty && !paused, restored });
}
