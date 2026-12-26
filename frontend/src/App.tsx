import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { CalendarCheck2, HeartPulse, Dumbbell, CandlestickChart, Wallet, BarChart3, Settings, CloudUpload, Search, X } from "lucide-react";
import { initTelegramApp, haptic, setBackButtonHandler } from "./lib/telegram";
import { api, discardNeedsReview, flushOfflineQueue, retryNeedsReview, subscribeQueueState, type QueueState } from "./lib/api";
import { formatDateFull, getAppTimezone, setAppTimezone, subscribeTimezone, timezoneLabel } from "./lib/format";
import type { TabId } from "./types";
import { TodayTab } from "./tabs/TodayTab";
import { LiveClock, Skeleton } from "./components/ui";
import { TabErrorBoundary } from "./components/SectionSettings";
import { GlobalSearch } from "./components/backupSearch";

// Lazy-load non-Today tabs: smaller first paint inside the Mini App.
const CheckInTab = lazy(() => import("./tabs/CheckInTab").then((m) => ({ default: m.CheckInTab })));
const GymTab = lazy(() => import("./tabs/GymTab").then((m) => ({ default: m.GymTab })));
const TradingTab = lazy(() => import("./tabs/TradingTab").then((m) => ({ default: m.TradingTab })));
const FinanceTab = lazy(() => import("./tabs/FinanceTab").then((m) => ({ default: m.FinanceTab })));
const AnalyticsTab = lazy(() => import("./tabs/AnalyticsTab").then((m) => ({ default: m.AnalyticsTab })));
const SettingsTab = lazy(() => import("./tabs/SettingsTab").then((m) => ({ default: m.SettingsTab })));

// Fixed bottom tabs (phase13): dashboard, health, gym, trading, finance, reports.
const NAV_ITEMS: { id: Exclude<TabId, "settings">; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "today", label: "امروز", Icon: CalendarCheck2 },
  { id: "checkin", label: "سلامت", Icon: HeartPulse },
  { id: "gym", label: "باشگاه", Icon: Dumbbell },
  { id: "trading", label: "ترید", Icon: CandlestickChart },
  { id: "finance", label: "مالی", Icon: Wallet },
  { id: "analytics", label: "گزارش‌ها", Icon: BarChart3 },
];

/** Toast contract for every tab: onToast(message, isError?, undo?).
 *  When `undo` is given the toast stays 6s with a «بازگردانی» button. */
export type ToastFn = (message: string, isError?: boolean, undo?: () => void) => void;

interface ToastState {
  id: number;
  msg: string;
  err: boolean;
  undo?: () => void;
}

export default function App() {
  const [tab, setTab] = useState<TabId>("today");
  const [toast, setToast] = useState<ToastState | null>(null);
  const [queue, setQueue] = useState<QueueState>({ pending: 0, needsReview: 0, needsReviewMessage: "" });
  const [tz, setTz] = useState(getAppTimezone());
  const [searchOpen, setSearchOpen] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    initTelegramApp();
    // Timezone source of truth: ui_defaults.timezone (default Asia/Tehran).
    api
      .getCached<{ ok: true; defaults?: { timezone?: string } }>("/api/settings/defaults", 60000)
      .then((r) => setAppTimezone(r.defaults?.timezone))
      .catch(() => {}); // offline: keep stored/default timezone
    void flushOfflineQueue();
    const unsubQueue = subscribeQueueState(setQueue);
    const unsubTz = subscribeTimezone(setTz);
    return () => {
      unsubQueue();
      unsubTz();
    };
  }, []);

  // Native Telegram BackButton: visible on every non-Today tab, returns to
  // Today instead of closing the Mini App (drafts survive either way).
  useEffect(() => {
    if (tab !== "trading") {
      setBackButtonHandler(tab === "today" ? null : () => setTab("today"));
    }
    const onBack = () => setTab("today");
    window.addEventListener("mylife:back-to-today", onBack);
    return () => window.removeEventListener("mylife:back-to-today", onBack);
  }, [tab]);

  const showToast = useCallback<ToastFn>((msg, err = false, undo) => {
    window.clearTimeout(toastTimer.current);
    const id = Date.now() + Math.random();
    setToast({ id, msg, err, undo });
    toastTimer.current = window.setTimeout(
      () => setToast((curr) => (curr?.id === id ? null : curr)),
      undo ? 6000 : err ? 4500 : 2800
    );
  }, []);

  const goTab = useCallback((next: TabId) => {
    haptic("select");
    setTab(next);
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div dir="rtl" className="app-shell max-w-lg mx-auto">
      <header className="flex items-start justify-between gap-2 mb-4">
        <div className="min-w-0">
          <h1 className="text-base font-bold tracking-tight">مرکز کنترل زندگی و ترید</h1>
          <p className="text-xs text-zinc-300 mt-1">
            <LiveClock intervalMs={60_000}>{() => formatDateFull()}</LiveClock>
            <span className="text-zinc-400"> • {timezoneLabel(tz)}</span>
          </p>
          {queue.pending > 0 && (
            <button
              type="button"
              onClick={() => void flushOfflineQueue()}
              className="mt-1.5 inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl bg-amber-600/20 border border-amber-500/50 text-amber-100 text-xs font-semibold"
              aria-label="تلاش دوباره برای ارسال موارد در انتظار"
            >
              <CloudUpload className="w-4 h-4" />
              در انتظار ارسال: {queue.pending} — برای تلاش دوباره بزن
            </button>
          )}
          {queue.needsReview > 0 && (
            <div role="alert" className="mt-1.5 rounded-xl bg-rose-600/15 border border-rose-500/50 text-rose-100 text-xs leading-6 p-3 space-y-2">
              <p>
                {queue.needsReview} ثبت آفلاین را سرور نپذیرفت و برای بررسی نگه داشته شده (حذف نشده):
                {queue.needsReviewMessage ? ` «${queue.needsReviewMessage}»` : ""}
              </p>
              <div className="flex gap-1.5">
                <button type="button" onClick={retryNeedsReview}
                  className="flex-1 min-h-11 px-3 rounded-lg bg-rose-600/30 border border-rose-400/60 font-bold">
                  تلاش دوباره
                </button>
                <button type="button" onClick={discardNeedsReview}
                  className="flex-1 min-h-11 px-3 rounded-lg bg-zinc-800 border border-zinc-600 font-bold">
                  حذف دستی این ثبت‌ها
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="min-w-11 min-h-11 grid place-items-center rounded-xl border bg-zinc-900 border-zinc-700 text-zinc-300"
            aria-label="جست‌وجوی سراسری"
            title="جست‌وجوی سراسری"
          >
            <Search className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => goTab(tab === "settings" ? "today" : "settings")}
            className={`min-w-11 min-h-11 grid place-items-center rounded-xl border ${tab === "settings" ? "bg-indigo-600/25 border-indigo-400 text-indigo-200" : "bg-zinc-900 border-zinc-700 text-zinc-300"}`}
            aria-label="تنظیمات و لیست‌ها"
            title="تنظیمات و لیست‌ها"
          >
            <Settings className="w-5 h-5" />
          </button>
        </div>
      </header>

      {toast && (
        <div
          role="status"
          className={`fixed top-3 left-4 right-4 max-w-lg mx-auto z-50 px-3.5 py-2 rounded-xl text-sm font-medium border shadow-lg flex items-center gap-2 ${
            toast.err
              ? "bg-rose-950/95 border-rose-500/60 text-rose-100"
              : "bg-emerald-950/95 border-emerald-500/60 text-emerald-100"
          }`}
        >
          <span className="flex-1 leading-6">{toast.msg}</span>
          {toast.undo && (
            <button
              type="button"
              className="shrink-0 min-h-11 px-3.5 rounded-lg bg-white/15 border border-white/40 font-bold"
              onClick={() => {
                const undo = toast.undo;
                setToast(null);
                window.clearTimeout(toastTimer.current);
                haptic("select");
                undo?.();
              }}
            >
              بازگردانی
            </button>
          )}
          <button
            type="button"
            aria-label="بستن پیام"
            className="shrink-0 min-w-11 min-h-11 grid place-items-center rounded-lg"
            onClick={() => setToast(null)}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <main>
        <TabErrorBoundary key={tab}>
          <Suspense fallback={<Skeleton rows={4} />}>
            {tab === "today" && <TodayTab onToast={showToast} onNavigate={goTab} />}
            {tab === "checkin" && <CheckInTab onToast={showToast} />}
            {tab === "gym" && <GymTab onToast={showToast} />}
            {tab === "trading" && <TradingTab onToast={showToast} />}
            {tab === "finance" && <FinanceTab onToast={showToast} />}
            {tab === "analytics" && <AnalyticsTab onToast={showToast} />}
            {tab === "settings" && <SettingsTab onToast={showToast} onNavigate={(t: string) => goTab(t as TabId)} />}
          </Suspense>
        </TabErrorBoundary>
      </main>

      {/* Thumb-friendly Bottom Navigation with iOS/Android safe-area */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-zinc-950/90 backdrop-blur-md border-t border-zinc-800/80 safe-bottom">
        <div className="max-w-lg mx-auto grid grid-cols-6 gap-1 px-2 pt-1.5">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => goTab(id)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[52px] py-1.5 rounded-xl text-[10px] font-medium transition ${
                  active ? "text-indigo-300 bg-indigo-500/15" : "text-zinc-400"
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} onNavigate={goTab} />
    </div>
  );
}
