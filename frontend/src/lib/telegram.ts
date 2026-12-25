interface TgThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
  text_color?: string;
  hint_color?: string;
  button_color?: string;
  button_text_color?: string;
}

interface TgBackButton {
  show: () => void;
  hide: () => void;
  onClick: (cb: () => void) => void;
  offClick: (cb: () => void) => void;
}

interface TgWebApp {
  initData?: string;
  themeParams?: TgThemeParams;
  viewportHeight?: number;
  viewportStableHeight?: number;
  ready: () => void;
  expand: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  enableClosingConfirmation?: () => void;
  disableClosingConfirmation?: () => void;
  BackButton?: TgBackButton;
  onEvent?: (event: string, cb: () => void) => void;
  offEvent?: (event: string, cb: () => void) => void;
  HapticFeedback?: {
    impactOccurred: (style: "light" | "medium" | "heavy") => void;
    notificationOccurred: (type: "error" | "success" | "warning") => void;
    selectionChanged: () => void;
  };
}

export function getTelegramWebApp(): TgWebApp | null {
  const tg = (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp;
  return tg ?? null;
}

export function getInitData(): string {
  return getTelegramWebApp()?.initData ?? "";
}

function applyTheme(tg: TgWebApp): void {
  const tp = tg.themeParams;
  const root = document.documentElement;
  if (tp?.bg_color) {
    root.style.setProperty("--bg", tp.bg_color);
    tg.setBackgroundColor?.(tp.bg_color);
  }
  if (tp?.secondary_bg_color) {
    root.style.setProperty("--surface", tp.secondary_bg_color);
    tg.setHeaderColor?.(tp.secondary_bg_color);
  }
  if (tp?.text_color) root.style.setProperty("--text", tp.text_color);
  if (tp?.hint_color) root.style.setProperty("--muted", tp.hint_color);
  if (tp?.button_color) root.style.setProperty("--accent", tp.button_color);
  if (tp?.button_text_color) root.style.setProperty("--accent-text", tp.button_text_color);
}

function applyViewport(tg: TgWebApp): void {
  const h = tg.viewportStableHeight || tg.viewportHeight;
  if (h && h > 0) {
    document.documentElement.style.setProperty("--tg-viewport-height", `${h}px`);
  }
}

export function initTelegramApp(): void {
  const tg = getTelegramWebApp();
  if (!tg) return;
  try {
    tg.ready();
    tg.expand();
    applyTheme(tg);
    applyViewport(tg);
    // Phase 2: react to theme switches and viewport resizes (keyboard,
    // rotation, expand/collapse) instead of freezing the first values.
    tg.onEvent?.("themeChanged", () => applyTheme(tg));
    tg.onEvent?.("viewportChanged", () => applyViewport(tg));
  } catch {
    // Graceful fallback outside Telegram client
  }
}

let closingConfirmationOn = false;

/** Warn before closing the Mini App while a form draft is non-empty. */
export function setClosingConfirmation(enabled: boolean): void {
  if (enabled === closingConfirmationOn) return;
  const tg = getTelegramWebApp();
  if (!tg) return;
  try {
    if (enabled) tg.enableClosingConfirmation?.();
    else tg.disableClosingConfirmation?.();
    closingConfirmationOn = enabled;
  } catch {}
}

let backHandler: (() => void) | null = null;

/**
 * Shows Telegram's native BackButton while `handler` is set (e.g. a modal is
 * open or a non-Today tab is active); pass null to hide it.
 */
export function setBackButtonHandler(handler: (() => void) | null): void {
  const tg = getTelegramWebApp();
  const bb = tg?.BackButton;
  if (!bb) return;
  try {
    if (backHandler) bb.offClick(backHandler);
    backHandler = handler;
    if (handler) {
      bb.onClick(handler);
      bb.show();
    } else {
      bb.hide();
    }
  } catch {}
}

export function haptic(type: "light" | "success" | "error" | "select" = "light"): void {
  const hf = getTelegramWebApp()?.HapticFeedback;
  if (!hf) return;
  try {
    if (type === "success" || type === "error") hf.notificationOccurred(type);
    else if (type === "select") hf.selectionChanged();
    else hf.impactOccurred("light");
  } catch {}
}
