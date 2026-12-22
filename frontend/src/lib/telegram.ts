interface TgThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
  text_color?: string;
  hint_color?: string;
  button_color?: string;
  button_text_color?: string;
}

interface TgWebApp {
  initData?: string;
  themeParams?: TgThemeParams;
  ready: () => void;
  expand: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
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

export function initTelegramApp(): void {
  const tg = getTelegramWebApp();
  if (!tg) return;
  try {
    tg.ready();
    tg.expand();
    const tp = tg.themeParams;
    const root = document.documentElement;
    // Keep dark-mode first aesthetics while respecting Telegram dark theme params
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
  } catch {
    // Graceful fallback outside Telegram client
  }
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
