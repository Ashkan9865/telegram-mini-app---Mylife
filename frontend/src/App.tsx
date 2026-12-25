import React, { useCallback, useEffect, useState } from "react";
import { CalendarCheck2, MoonStar, Dumbbell, CandlestickChart, Wallet, BarChart3 } from "lucide-react";
import { initTelegramApp, haptic, setBackButtonHandler } from "./lib/telegram";
import type { TabId } from "./types";
import { TodayTab } from "./tabs/TodayTab";
import { CheckInTab } from "./tabs/CheckInTab";
import { GymTab } from "./tabs/GymTab";
import { TradingTab } from "./tabs/TradingTab";
import { FinanceTab } from "./tabs/FinanceTab";
import { AnalyticsTab } from "./tabs/AnalyticsTab";

const NAV_ITEMS: { id: Exclude<TabId, "analytics">; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "today", label: "امروز", Icon: CalendarCheck2 },
  { id: "checkin", label: "خواب و غذا", Icon: MoonStar },
  { id: "gym", label: "باشگاه", Icon: Dumbbell },
  { id: "trading", label: "ترید", Icon: CandlestickChart },
  { id: "finance", label: "مالی", Icon: Wallet },
];

export default function App() {
  const [tab, setTab] = useState<TabId>("today");
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);

  useEffect(() => {
    initTelegramApp();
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

  const showToast = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 2800);
  }, []);

  return (
    <div dir="rtl" className="app-shell max-w-lg mx-auto">
      <header className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-base font-bold tracking-tight">مرکز کنترل زندگی و ترید</h1>
        </div>
        <button
          type="button"
          onClick={() => {
            haptic("select");
            setTab(tab === "analytics" ? "today" : "analytics");
          }}
          className={`p-2 rounded-xl border transition ${
            tab === "analytics"
              ? "bg-indigo-600/25 border-indigo-500 text-indigo-300"
              : "bg-zinc-900 border-zinc-800 text-zinc-400"
          }`}
          aria-label="گزارش AI و بکاپ"
          title="گزارش AI و بکاپ"
        >
          <BarChart3 className="w-4 h-4" />
        </button>
      </header>

      {toast && (
        <div
          className={`fixed top-3 left-4 right-4 max-w-lg mx-auto z-50 px-3.5 py-2.5 rounded-xl text-xs font-medium border shadow-lg text-center ${
            toast.err
              ? "bg-rose-950/95 border-rose-500/50 text-rose-200"
              : "bg-emerald-950/95 border-emerald-500/50 text-emerald-200"
          }`}
        >
          {toast.msg}
        </div>
      )}

      <main>
        {tab === "today" && <TodayTab onToast={showToast} />}
        {tab === "checkin" && <CheckInTab onToast={showToast} />}
        {tab === "gym" && <GymTab onToast={showToast} />}
        {tab === "trading" && <TradingTab onToast={showToast} />}
        {tab === "finance" && <FinanceTab onToast={showToast} />}
        {tab === "analytics" && <AnalyticsTab onToast={showToast} />}
      </main>

      {/* Thumb-friendly Bottom Navigation with iOS/Android safe-area */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-zinc-950/90 backdrop-blur-md border-t border-zinc-800/80 safe-bottom">
        <div className="max-w-lg mx-auto grid grid-cols-5 gap-1 px-2 pt-1.5">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  haptic("select");
                  setTab(id);
                }}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-medium transition ${
                  active ? "text-indigo-400 bg-indigo-500/10" : "text-zinc-500"
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
