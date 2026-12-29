import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ExternalLink, Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateGregorian, formatMoney, formatNum, toLocalDateString } from "../lib/format";
import { normalizeNumericText, optionalNumber, requiredNumber } from "../lib/numbers";
import { arr, avg, lastNDates, loadDefaults, num, saveDefaults, sum } from "../lib/phase13";
import type { FinanceLog, Trade } from "../types";
import { Sparkline } from "./charts";
import type { Toast } from "./healthPanels";
import { Field, SectionTitle, SubmitButton } from "./ui";

export function tradeScore(t: Trade): number | null {
  const parts: [number, number][] = []; // [score0-100, weight]
  const checks = Object.values(t.checklist ?? {});
  if (checks.length) parts.push([(checks.filter(Boolean).length / checks.length) * 100, 3]);
  else if (t.checklist_score) parts.push([Math.min(100, t.checklist_score), 3]);
  if (t.rating !== null && t.rating !== undefined) parts.push([(t.rating / 5) * 100, 2]);
  const adherence = avg((t.checkins ?? []).map((c) => c.rule_adherence).filter((x): x is number => x !== null && x !== undefined));
  if (adherence !== null) parts.push([(adherence / 5) * 100, 3]);
  if (t.actual_rr !== null && t.actual_rr !== undefined) parts.push([Math.max(0, Math.min(100, 50 + t.actual_rr * 25)), 2]);
  if (!parts.length) return null;
  return Math.round(sum(parts.map(([s, w]) => s * w)) / sum(parts.map(([, w]) => w)));
}

interface StatsLike { account?: { starting_balance_usdt?: number; current_balance_usdt?: number } }

/** Trading: equity, expectancy, breakdowns, daily loss cap, screenshot,
 *  multi-account, weekly review, trade score. */
export function TradingInsights({ trades, stats, onToast, onChanged }: {
  trades: Trade[]; stats: StatsLike | null; onToast: Toast; onChanged: () => void;
}) {
  const [defaults, setDefaults] = useState<Record<string, unknown>>({});
  const [cap, setCap] = useState("");
  const [account, setAccount] = useState("");
  const [newAccount, setNewAccount] = useState("");
  const [shotFor, setShotFor] = useState<number | null>(null);
  const [shotUrl, setShotUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [breakBy, setBreakBy] = useState<"strategy" | "symbol" | "timeframe" | "session" | "account">("strategy");

  const loadDefs = useCallback(() => loadDefaults().then((d) => {
    setDefaults(d);
    setCap(num(d.daily_loss_cap_usdt) !== null ? String(d.daily_loss_cap_usdt) : "");
    setAccount(typeof d.trading_active_account === "string" ? d.trading_active_account : "");
  }).catch(() => {}), []);
  useEffect(() => { void loadDefs(); }, [loadDefs]);

  const accounts = useMemo(() => {
    const fromDefs = arr<string>(defaults.trading_accounts).filter(Boolean);
    const fromTrades = trades.map((t) => t.exchange).filter(Boolean);
    return [...new Set([...fromDefs, ...fromTrades])];
  }, [defaults, trades]);
  const scoped = account ? trades.filter((t) => t.exchange === account) : trades;
  const closed = scoped.filter((t) => t.status === "closed" || t.outcome === "win" || t.outcome === "loss");
  const wins = closed.filter((t) => t.total_net_pnl_usdt > 0);
  const losses = closed.filter((t) => t.total_net_pnl_usdt < 0);
  const expectancy = closed.length ? avg(closed.map((t) => t.total_net_pnl_usdt)) : null;
  const expectancyR = avg(closed.map((t) => t.actual_rr).filter((x): x is number => x !== null && x !== undefined));
  const pf = losses.length && sum(losses.map((t) => t.total_net_pnl_usdt)) !== 0
    ? sum(wins.map((t) => t.total_net_pnl_usdt)) / Math.abs(sum(losses.map((t) => t.total_net_pnl_usdt))) : null;

  const equity = useMemo(() => {
    const start = num(stats?.account?.starting_balance_usdt);
    const sorted = [...closed].sort((a, b) => a.entry_at.localeCompare(b.entry_at));
    let run = start ?? 0;
    const pts = sorted.map((t) => { run += t.total_net_pnl_usdt; return { label: t.entry_local_date?.slice(5) ?? "", value: Math.round(run * 100) / 100 }; });
    return { pts, startKnown: start !== null };
  }, [closed, stats]);

  const today = toLocalDateString();
  const todayPnl = sum(scoped.filter((t) => t.entry_local_date === today).map((t) => t.total_net_pnl_usdt));
  const capNum = num(defaults.daily_loss_cap_usdt);
  const capHit = capNum !== null && todayPnl <= -Math.abs(capNum);

  const breakdown = useMemo(() => {
    const key = (t: Trade) => breakBy === "strategy" ? (t.strategy || "نامشخص")
      : breakBy === "symbol" ? t.symbol : breakBy === "timeframe" ? (t.timeframe || "نامشخص")
      : breakBy === "account" ? (t.exchange || "نامشخص")
      : (() => { const h = new Date(t.entry_at).getHours(); return h < 8 ? "آسیا/صبح" : h < 16 ? "اروپا/روز" : "آمریکا/شب"; })();
    const by = new Map<string, Trade[]>();
    for (const t of closed) by.set(key(t), [...(by.get(key(t)) ?? []), t]);
    return [...by.entries()].map(([k, ts]) => ({
      k, n: ts.length, pnl: sum(ts.map((t) => t.total_net_pnl_usdt)),
      wr: ts.length ? Math.round((ts.filter((t) => t.total_net_pnl_usdt > 0).length / ts.length) * 100) : 0,
      exp: avg(ts.map((t) => t.total_net_pnl_usdt)),
    })).sort((a, b) => b.pnl - a.pnl);
  }, [closed, breakBy]);

  const week = useMemo(() => {
    const days = lastNDates(7);
    const ts = scoped.filter((t) => days.includes(t.entry_local_date));
    const scores = ts.map(tradeScore).filter((x): x is number => x !== null);
    return {
      n: ts.length, pnl: sum(ts.map((t) => t.total_net_pnl_usdt)),
      wr: ts.length ? Math.round((ts.filter((t) => t.total_net_pnl_usdt > 0).length / ts.length) * 100) : null,
      score: avg(scores), open: ts.filter((t) => t.status !== "closed").length,
      best: [...ts].sort((a, b) => b.total_net_pnl_usdt - a.total_net_pnl_usdt)[0],
      worst: [...ts].sort((a, b) => a.total_net_pnl_usdt - b.total_net_pnl_usdt)[0],
    };
  }, [scoped]);

  async function saveCap() {
    const r = optionalNumber(cap, "سقف ضرر روزانه", { min: 0 });
    if (!r.ok) return onToast(r.error, true);
    setSaving(true);
    try { setDefaults(await saveDefaults({ daily_loss_cap_usdt: r.value })); onToast(r.value === null ? "سقف ضرر روزانه برداشته شد" : "سقف ضرر روزانه ذخیره شد"); }
    catch (e) { onToast(e instanceof Error ? e.message : "خطا در ذخیره سقف ضرر", true); }
    finally { setSaving(false); }
  }
  async function chooseAccount(a: string) {
    setAccount(a);
    try { setDefaults(await saveDefaults({ trading_active_account: a || null })); } catch {}
  }
  async function addAccount() {
    const name = newAccount.trim(); if (!name) return;
    setSaving(true);
    try {
      setDefaults(await saveDefaults({ trading_accounts: [...new Set([...accounts, name])], trading_active_account: name }));
      setAccount(name); setNewAccount(""); onToast(`حساب «${name}» اضافه و فعال شد`);
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در افزودن حساب", true); }
    finally { setSaving(false); }
  }
  async function saveScreenshot(t: Trade) {
    const url = shotUrl.trim();
    if (url && !/^https?:\/\//i.test(url)) return onToast("لینک اسکرین‌شات باید با http شروع شود", true);
    setSaving(true);
    try {
      await api.patch(`/api/trading/trades/${t.id}`, { entry_screenshot_url: url });
      onToast("لینک اسکرین‌شات ذخیره شد"); setShotFor(null); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ذخیره لینک", true); }
    finally { setSaving(false); }
  }
  async function saveWeeklyReview() {
    const body = [
      `پوزیشن‌های ۷ روز: ${week.n} (باز: ${week.open})`,
      `PnL هفته: ${formatNum(week.pnl, 2)} USDT`,
      `نرخ برد: ${week.wr === null ? "—" : `${week.wr}٪`}`,
      `میانگین امتیاز ترید: ${week.score === null ? "—" : formatNum(week.score, 0)} از ۱۰۰`,
      week.best ? `بهترین: ${week.best.symbol} (${formatNum(week.best.total_net_pnl_usdt, 2)}$)` : "",
      week.worst ? `بدترین: ${week.worst.symbol} (${formatNum(week.worst.total_net_pnl_usdt, 2)}$)` : "",
      capNum !== null ? `سقف ضرر روزانه: ${formatNum(capNum, 2)}$ • امروز: ${formatNum(todayPnl, 2)}$` : "سقف ضرر روزانه تعیین نشده",
    ].filter(Boolean).join("\n");
    setSaving(true);
    try {
      await api.post("/api/trading/journal", { kind: "weekly_review", title: `مرور هفتگی ترید — ${today}`, body, symbol: "", timeframe: "" });
      onToast("مرور هفتگی در دفترچه ثبت شد"); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت مرور هفتگی", true); }
    finally { setSaving(false); }
  }

  const cell = (label: string, value: string, cls = "") => (
    <div className="glass-row rounded-2xl p-2.5 text-center">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div dir="ltr" className={`text-sm font-bold tabular-nums mt-0.5 ${cls}`}>{value}</div>
    </div>
  );
  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>عملکرد و ریسک ترید</SectionTitle>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="حساب ترید">
        <button type="button" aria-pressed={!account} onClick={() => chooseAccount("")}
          className={`min-h-11 px-3 rounded-xl text-xs border ${!account ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>همه حساب‌ها</button>
        {accounts.map((a) => (
          <button key={a} type="button" aria-pressed={account === a} onClick={() => chooseAccount(a)}
            className={`min-h-11 px-3 rounded-xl text-xs border ${account === a ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>{a}</button>
        ))}
      </div>
      <div className="flex gap-2">
        <input className="input-base flex-1" placeholder="حساب جدید (مثلاً Toobit اصلی)" value={newAccount} onChange={(e) => setNewAccount(e.target.value)} aria-label="نام حساب جدید" />
        <button type="button" disabled={!newAccount.trim() || saving} onClick={addAccount}
          className="min-h-11 px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1"><Plus className="w-4 h-4" /> حساب</button>
      </div>
      <div>
        <div className="text-[11px] font-semibold text-zinc-400 mb-1">{equity.startKnown ? "منحنی موجودی (Equity)" : "PnL تجمعی (سرمایه اولیه نامشخص)"}</div>
        <Sparkline points={equity.pts} height={64} format={(v) => `${formatNum(v, 0)}$`} />
      </div>
      <div className="grid grid-cols-4 gap-2">
        {cell("Expectancy", expectancy === null ? "—" : `${formatNum(expectancy, 2)}$`, (expectancy ?? 0) >= 0 ? "text-emerald-300" : "text-rose-300")}
        {cell("Expectancy R", expectancyR === null ? "—" : `${formatNum(expectancyR, 2)}R`)}
        {cell("Profit Factor", pf === null ? "—" : formatNum(pf, 2))}
        {cell("PnL امروز", `${formatNum(todayPnl, 2)}$`, todayPnl >= 0 ? "text-emerald-300" : "text-rose-300")}
      </div>
      {capHit && <p role="alert" className="rounded-2xl border border-rose-500/60 bg-rose-600/10 p-3 text-xs text-rose-100 inline-flex items-center gap-1.5 w-full"><AlertTriangle className="w-4 h-4 shrink-0" /> سقف ضرر روزانه رد شده است؛ امروز دیگر پوزیشن جدید باز نکن.</p>}
      <div className="flex gap-2 items-end">
        <Field label="سقف ضرر روزانه (USDT)"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={cap} onChange={(e) => setCap(normalizeNumericText(e.target.value))} /></Field>
        <button type="button" disabled={saving} onClick={saveCap} className="min-h-11 px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50 shrink-0">ذخیره سقف</button>
      </div>
      {capNum !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-zinc-400"><span>مصرف سقف ضرر امروز</span><span dir="ltr" className="tabular-nums">{formatNum(Math.min(100, Math.max(0, (-todayPnl / Math.abs(capNum)) * 100)), 0)}%</span></div>
          <div className="progress"><i style={{ width: `${Math.min(100, Math.max(0, (-todayPnl / Math.abs(capNum)) * 100))}%`, background: capHit ? "#F04438" : undefined }} /></div>
        </div>
      )}
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="تفکیک عملکرد">
          {([["strategy", "استراتژی"], ["symbol", "نماد"], ["timeframe", "تایم‌فریم"], ["session", "سشن"], ["account", "حساب"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={breakBy === k} onClick={() => setBreakBy(k)}
              className={`min-h-11 px-3 rounded-xl text-xs border ${breakBy === k ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>{l}</button>
          ))}
        </div>
        {breakdown.length === 0 ? <p className="text-xs text-zinc-400">پوزیشن بسته‌ای برای تفکیک نیست.</p>
          : breakdown.slice(0, 8).map((r) => (
            <div key={r.k} className="flex items-center justify-between gap-2 text-xs glass-row rounded-xl px-3 py-2">
              <span className="min-w-0 truncate font-medium">{r.k} <span className="text-zinc-400">({r.n})</span></span>
              <span dir="ltr" className="tabular-nums shrink-0">
                <span className={r.pnl >= 0 ? "text-emerald-300" : "text-rose-300"}>{formatNum(r.pnl, 2)}$</span>
                <span className="text-zinc-400"> • WR {r.wr}% • Exp {r.exp === null ? "—" : formatNum(r.exp, 2)}</span>
              </span>
            </div>
          ))}
      </div>
      <div className="space-y-1.5 border-t border-zinc-800 pt-3">
        <div className="text-xs font-semibold text-zinc-200">مرور هفتگی</div>
        <p className="text-xs text-zinc-300 leading-6">
          {week.n} پوزیشن در ۷ روز • PnL <span dir="ltr" className="tabular-nums">{formatNum(week.pnl, 2)}$</span>
          {week.wr !== null ? ` • نرخ برد ${week.wr}٪` : ""}
          {week.score !== null ? ` • میانگین امتیاز ترید ${formatNum(week.score, 0)}/۱۰۰` : ""}
          {week.best ? ` • بهترین ${week.best.symbol}` : ""}{week.worst ? ` • بدترین ${week.worst.symbol}` : ""}
        </p>
        <SubmitButton variant="secondary" loading={saving} onClick={saveWeeklyReview}>ثبت مرور هفتگی در دفترچه</SubmitButton>
      </div>
      <div className="space-y-1.5 border-t border-zinc-800 pt-3">
        <div className="text-xs font-semibold text-zinc-200">امتیاز و اسکرین‌شات پوزیشن‌های اخیر</div>
        {scoped.slice(0, 6).map((t) => {
          const score = tradeScore(t);
          return (
            <div key={t.id} className="glass-row rounded-xl px-3 py-2 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{t.symbol} <span className="text-zinc-400">{t.side} • {formatDateGregorian(t.entry_local_date)}</span></span>
                <span className="tabular-nums shrink-0">امتیاز: <b>{score === null ? "—" : `${score}/۱۰۰`}</b></span>
              </div>
              <div className="flex gap-1.5">
                {t.entry_screenshot_url ? (
                  <a href={t.entry_screenshot_url} target="_blank" rel="noreferrer"
                    className="flex-1 min-h-11 rounded-xl border border-sky-500/50 text-sky-200 inline-flex items-center justify-center gap-1 font-semibold">
                    <ExternalLink className="w-4 h-4" /> دیدن اسکرین‌شات
                  </a>
                ) : null}
                <button type="button" onClick={() => { setShotFor(shotFor === t.id ? null : t.id); setShotUrl(t.entry_screenshot_url || ""); }}
                  className="flex-1 min-h-11 rounded-xl border border-zinc-700 text-zinc-200 font-semibold">
                  {t.entry_screenshot_url ? "ویرایش لینک اسکرین‌شات" : "افزودن لینک اسکرین‌شات"}
                </button>
              </div>
              {shotFor === t.id && (
                <div className="flex gap-2">
                  <input dir="ltr" inputMode="url" className="input-base flex-1 text-left" placeholder="https://…" value={shotUrl} onChange={(e) => setShotUrl(e.target.value)} aria-label="لینک اسکرین‌شات" />
                  <button type="button" disabled={saving} onClick={() => saveScreenshot(t)} className="min-h-11 px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50 shrink-0">ذخیره</button>
                </div>
              )}
            </div>
          );
        })}
        {scoped.length === 0 && <p className="text-xs text-zinc-400">پوزیشنی نیست.</p>}
      </div>
    </div>
  );
}

interface Recurring { id: string; kind: FinanceLog["kind"]; currency: FinanceLog["currency"]; amount: number; category: string; payment_method: string; day: number }

/** Finance: accounts/balances, monthly budget, recurring, savings goal, FX. */
export function FinanceInsights({ items, onToast, onChanged }: { items: FinanceLog[]; onToast: Toast; onChanged: () => void }) {
  const [defaults, setDefaults] = useState<Record<string, unknown>>({});
  const [budget, setBudget] = useState(""); const [goal, setGoal] = useState(""); const [goalSaved, setGoalSaved] = useState("");
  const [fx, setFx] = useState(""); const [saving, setSaving] = useState(false);
  const [rec, setRec] = useState({ kind: "expense" as FinanceLog["kind"], currency: "IRT" as FinanceLog["currency"], amount: "", category: "", payment: "", day: "" });
  const [editingRecId, setEditingRecId] = useState<string | null>(null);

  const loadDefs = useCallback(() => loadDefaults().then((d) => {
    setDefaults(d);
    setBudget(num(d.finance_monthly_budget_irt) !== null ? String(d.finance_monthly_budget_irt) : "");
    setGoal(num(d.finance_savings_goal_irt) !== null ? String(d.finance_savings_goal_irt) : "");
    setGoalSaved(num(d.finance_savings_goal_saved_irt) !== null ? String(d.finance_savings_goal_saved_irt) : "");
    setFx(num(d.finance_fx_usd_irt) !== null ? String(d.finance_fx_usd_irt) : "");
  }).catch(() => {}), []);
  useEffect(() => { void loadDefs(); }, [loadDefs]);

  const accounts = useMemo(() => {
    const by = new Map<string, { name: string; currency: string; balance: number }>();
    for (const i of items) {
      const name = i.payment_method?.trim() || "بدون حساب";
      const key = `${name}|${i.currency}`;
      const delta = i.kind === "income" ? i.amount : -i.amount;
      const cur = by.get(key) ?? { name, currency: i.currency, balance: 0 };
      cur.balance += delta; by.set(key, cur);
    }
    return [...by.values()].sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
  }, [items]);

  const monthPrefix = toLocalDateString().slice(0, 7);
  const monthExpenseIrt = sum(items.filter((i) => i.kind === "expense" && i.currency === "IRT" && i.local_date.startsWith(monthPrefix)).map((i) => i.amount));
  const budgetNum = num(defaults.finance_monthly_budget_irt);
  const goalNum = num(defaults.finance_savings_goal_irt);
  const savedNum = num(defaults.finance_savings_goal_saved_irt) ??
    sum(items.filter((i) => i.kind === "saving" && i.currency === "IRT").map((i) => i.amount));
  const fxNum = num(defaults.finance_fx_usd_irt);
  const recurring = arr<Recurring>(defaults.finance_recurring);
  const detected = useMemo(() => {
    const by = new Map<string, FinanceLog[]>();
    for (const i of items) {
      const k = `${i.kind}|${i.currency}|${i.category}|${i.amount}`;
      by.set(k, [...(by.get(k) ?? []), i]);
    }
    return [...by.values()].filter((xs) => xs.length >= 2).slice(0, 5);
  }, [items]);

  async function saveSettings() {
    const fields: [string, string][] = [["بودجه ماهانه", budget], ["هدف پس‌انداز", goal], ["پس‌انداز فعلی هدف", goalSaved], ["نرخ دلار (تومان)", fx]];
    const vals: (number | null)[] = [];
    for (const [label, raw] of fields) {
      const r = optionalNumber(raw, label, { min: 0 });
      if (!r.ok) return onToast(r.error, true);
      vals.push(r.value);
    }
    setSaving(true);
    try {
      setDefaults(await saveDefaults({
        finance_monthly_budget_irt: vals[0], finance_savings_goal_irt: vals[1],
        finance_savings_goal_saved_irt: vals[2], finance_fx_usd_irt: vals[3],
      }));
      onToast("بودجه، هدف و نرخ ارز ذخیره شد");
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ذخیره تنظیمات مالی", true); }
    finally { setSaving(false); }
  }
  async function addRecurring() {
    const amount = requiredNumber(rec.amount, "مبلغ تکرارشونده", { min: 0, allowZero: false });
    const day = requiredNumber(rec.day, "روز ماه", { min: 1, max: 31, integer: true });
    if (!amount.ok) return onToast(amount.error, true);
    if (!day.ok) return onToast(day.error, true);
    if (!rec.category.trim()) return onToast("دسته تراکنش تکرارشونده را وارد کن", true);
    const item: Recurring = {
      id: `${Date.now()}`, kind: rec.kind, currency: rec.currency, amount: amount.value!,
      category: rec.category.trim(), payment_method: rec.payment.trim(), day: day.value!,
    };
    setSaving(true);
    try {
      setDefaults(await saveDefaults({ finance_recurring: editingRecId ? recurring.map((r) => r.id === editingRecId ? { ...item, id: editingRecId } : r) : [...recurring, item] }));
      setRec({ ...rec, amount: "", category: "" }); setEditingRecId(null); onToast(editingRecId ? "تراکنش تکرارشونده ویرایش شد" : "تراکنش تکرارشونده اضافه شد");
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در افزودن تکرارشونده", true); }
    finally { setSaving(false); }
  }
  async function removeRecurring(id: string) {
    try { setDefaults(await saveDefaults({ finance_recurring: recurring.filter((r) => r.id !== id) })); }
    catch (e) { onToast(e instanceof Error ? e.message : "خطا در حذف", true); }
  }
  async function postRecurring(r: Recurring) {
    setSaving(true);
    try {
      await api.post("/api/finance", { kind: r.kind, currency: r.currency, amount: r.amount, category: r.category, payment_method: r.payment_method, note: "تراکنش تکرارشونده" });
      onToast("تراکنش تکرارشونده ثبت شد"); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت", true); }
    finally { setSaving(false); }
  }

  const bar = (label: string, value: number, total: number | null, text: string) => (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] text-zinc-400"><span>{label}</span><span className="tabular-nums">{text}</span></div>
      {total !== null && total > 0
        ? <div className="progress"><i style={{ width: `${Math.min(100, (value / total) * 100)}%`, background: value > total ? "#F04438" : undefined }} /></div>
        : <p className="text-[11px] text-zinc-400">هدف/بودجه تعیین نشده است.</p>}
    </div>
  );
  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>حساب‌ها، بودجه و هدف</SectionTitle>
      {accounts.length === 0 ? <p className="text-xs text-zinc-400">تراکنشی نیست تا موجودی حساب حساب شود.</p>
        : accounts.slice(0, 8).map((a) => (
          <div key={`${a.name}-${a.currency}`} className="flex items-center justify-between gap-2 text-xs glass-row rounded-xl px-3 py-2">
            <span className="font-medium truncate">{a.name}</span>
            <span dir="ltr" className={`tabular-nums font-bold shrink-0 ${a.balance >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
              {formatMoney(a.balance, a.currency as FinanceLog["currency"])}
              {fxNum && a.currency !== "IRT" ? <span className="text-zinc-400 font-normal"> ≈ {formatMoney(a.balance * fxNum, "IRT")}</span> : null}
            </span>
          </div>
        ))}
      {bar("خرج این ماه (تومان)", monthExpenseIrt, budgetNum,
        `${formatMoney(monthExpenseIrt, "IRT")}${budgetNum !== null ? ` از ${formatMoney(budgetNum, "IRT")}` : ""}`)}
      {bar("هدف پس‌انداز (تومان)", savedNum, goalNum,
        `${formatMoney(savedNum, "IRT")}${goalNum !== null ? ` از ${formatMoney(goalNum, "IRT")} (${formatNum(Math.min(100, (savedNum / goalNum) * 100), 0)}٪)` : ""}`)}
      <div className="grid grid-cols-2 gap-2">
        <Field label="بودجه ماهانه (تومان)"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={budget} onChange={(e) => setBudget(normalizeNumericText(e.target.value))} /></Field>
        <Field label="نرخ دلار/تتر (تومان)"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={fx} onChange={(e) => setFx(normalizeNumericText(e.target.value))} /></Field>
        <Field label="هدف پس‌انداز (تومان)"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={goal} onChange={(e) => setGoal(normalizeNumericText(e.target.value))} /></Field>
        <Field label="پس‌انداز فعلی هدف (تومان)"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="از تراکنش‌ها" value={goalSaved} onChange={(e) => setGoalSaved(normalizeNumericText(e.target.value))} /></Field>
      </div>
      <SubmitButton variant="secondary" loading={saving} onClick={saveSettings}>ذخیره بودجه، هدف و نرخ ارز</SubmitButton>

      <div className="space-y-2 border-t border-zinc-800 pt-3">
        <div className="text-xs font-semibold text-zinc-200">تراکنش‌های تکرارشونده</div>
        {recurring.map((r) => (
          <div key={r.id} className="space-y-2 text-xs glass-row rounded-2xl p-3">
            <div className="font-semibold break-words">{r.category} • روز {r.day} ماه</div>
            <div dir="ltr" className="tabular-nums text-sm font-bold text-right">{formatMoney(r.amount, r.currency)}</div>
            <div className="flex gap-1.5">
              <button type="button" disabled={saving} onClick={() => postRecurring(r)} className="flex-1 min-h-11 px-3 rounded-xl bg-indigo-600/25 border border-indigo-500/50 text-indigo-100 font-semibold disabled:opacity-50">ثبت این ماه</button>
              <button type="button" aria-label={`ویرایش تکرارشونده ${r.category}`}
                onClick={() => { setEditingRecId(r.id); setRec({ kind: r.kind, currency: r.currency, amount: String(r.amount), category: r.category, payment: r.payment_method || "", day: String(r.day) }); }}
                className="flex-1 min-h-11 px-3 rounded-xl border border-indigo-500/40 text-indigo-100 font-semibold inline-flex items-center justify-center gap-1"><Pencil className="w-4 h-4" /> ویرایش</button>
              <button type="button" aria-label={`حذف تکرارشونده ${r.category}`} onClick={() => removeRecurring(r.id)} className="min-w-11 min-h-11 rounded-xl border border-rose-500/40 text-rose-200 grid place-items-center shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          </div>
        ))}
        {detected.length > 0 && (
          <p className="text-[11px] text-zinc-400 leading-5">الگوی تکراری دیده‌شده: {detected.map((xs) => `${xs[0]!.category} (${xs.length} بار)`).join("، ")}</p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="نوع"><select className="input-base" value={rec.kind} onChange={(e) => setRec({ ...rec, kind: e.target.value as FinanceLog["kind"] })}>
            <option value="expense">خرج</option><option value="income">درآمد</option><option value="saving">پس‌انداز</option></select></Field>
          <Field label="ارز"><select className="input-base" value={rec.currency} onChange={(e) => setRec({ ...rec, currency: e.target.value as FinanceLog["currency"] })}>
            <option value="IRT">تومان</option><option value="USD">USD</option><option value="USDT">USDT</option></select></Field>
          <Field label="مبلغ"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={rec.amount} onChange={(e) => setRec({ ...rec, amount: normalizeNumericText(e.target.value) })} /></Field>
          <Field label="روز ماه"><input dir="ltr" inputMode="numeric" className="input-base tabular-nums" placeholder="۱ تا ۳۱" value={rec.day} onChange={(e) => setRec({ ...rec, day: normalizeNumericText(e.target.value) })} /></Field>
          <Field label="دسته"><input className="input-base" placeholder="مثلاً اجاره" value={rec.category} onChange={(e) => setRec({ ...rec, category: e.target.value })} /></Field>
          <Field label="حساب/روش پرداخت"><input className="input-base" placeholder="اختیاری" value={rec.payment} onChange={(e) => setRec({ ...rec, payment: e.target.value })} /></Field>
        </div>
        <button type="button" disabled={saving} onClick={addRecurring}
          className="w-full min-h-11 rounded-xl border border-dashed border-zinc-600 text-xs font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"><Plus className="w-4 h-4" /> {editingRecId ? "ذخیره ویرایش تکرارشونده" : "افزودن تکرارشونده"}</button>
        {editingRecId && <button type="button" onClick={() => { setEditingRecId(null); setRec({ ...rec, amount: "", category: "" }); }}
          className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1"><X className="w-4 h-4" /> لغو ویرایش تکرارشونده</button>}
      </div>
    </div>
  );
}

import { JALALI_MONTHS, formatDateShort, jalaliMonthDays, jalaliParts, jalaliToIso } from "../lib/format";

/**
 * Blu-style monthly report (اشکان, 2026-12-29, from Blu Bank screenshots):
 * expense/income tabs, Jalali month switcher, month total, daily/weekly
 * bars, category share with drill-down, and #hashtags from notes.
 * Fetches the whole target month itself (from/to window, cursor pages) —
 * never just the 30 rows the transaction list happens to have loaded.
 * Toman only; transfers between own accounts are excluded, matching totals.
 */
export function FinanceMonthlyReport({ items: _listItems }: { items: FinanceLog[] }) {
  const nowJ = jalaliParts();
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [offset, setOffset] = useState(0);
  const [mode, setMode] = useState<"daily" | "weekly">("daily");
  const [rowsAll, setRowsAll] = useState<FinanceLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [openCat, setOpenCat] = useState<string | null>(null);
  const target = (() => { let y = nowJ.y, m = nowJ.m + offset; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return { y, m }; })();
  const monthDays = jalaliMonthDays(target.y, target.m);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setLoadErr(""); setOpenCat(null);
    (async () => {
      const from = jalaliToIso(target.y, target.m, 1);
      const to = jalaliToIso(target.y, target.m, monthDays);
      const all: FinanceLog[] = [];
      let beforeId: number | null = null;
      for (let page = 0; page < 20; page++) {
        const qs: string = `range=all&currency=IRT&limit=200&from=${from}&to=${to}${beforeId ? `&before_id=${beforeId}` : ""}`;
        const r: { ok: true; items: FinanceLog[]; has_more?: boolean; next_before_id?: number | null } =
          await api.get(`/api/finance?${qs}`);
        all.push(...(r.items ?? []));
        if (!r.has_more || !r.next_before_id) break;
        beforeId = r.next_before_id;
      }
      if (!cancelled) { setRowsAll(all); setLoading(false); }
    })().catch((e) => { if (!cancelled) { setLoadErr(e instanceof Error ? e.message : "خطا در بارگذاری گزارش ماه"); setLoading(false); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.y, target.m]);

  const rows = rowsAll.filter((i) => i.kind === kind && !i.is_transfer);
  const total = sum(rows.map((r) => r.amount));
  const byDay = new Map<number, number>();
  for (const r of rows) { const d = jalaliParts(r.local_date).d; byDay.set(d, (byDay.get(d) ?? 0) + r.amount); }
  const bars = mode === "daily"
    ? Array.from({ length: monthDays }, (_, i) => ({ label: String(i + 1), value: byDay.get(i + 1) ?? 0 }))
    : [1, 8, 15, 22, 29].filter((s) => s <= monthDays).map((start) => ({
        label: `${start} تا ${Math.min(monthDays, start + 6)}`,
        value: sum([...byDay.entries()].filter(([d]) => d >= start && d < start + 7).map(([, v]) => v)),
      }));
  const max = Math.max(1, ...bars.map((b) => b.value));
  const byCat = new Map<string, FinanceLog[]>();
  for (const r of rows) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r]);
  const cats = [...byCat.entries()]
    .map(([cat, xs]) => ({ cat, xs, v: sum(xs.map((x) => x.amount)) }))
    .sort((a, b) => b.v - a.v);
  const byTag = new Map<string, number>();
  for (const r of rows) {
    for (const tag of new Set((r.note || "").match(/#[^\s#]+/g) ?? [])) {
      byTag.set(tag, (byTag.get(tag) ?? 0) + r.amount);
    }
  }
  const tags = [...byTag.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>گزارش مالی ماهانه</SectionTitle>
      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="هزینه یا درآمد">
        {([["expense", "هزینه‌ها"], ["income", "درآمدها"]] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setOpenCat(null); }}
            className={`min-h-11 rounded-xl text-xs font-bold border ${kind === k ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>{l}</button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => setOffset(offset - 1)} className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-semibold">ماه قبل</button>
        <b className="text-sm">{JALALI_MONTHS[target.m - 1]} {target.y}</b>
        <button type="button" disabled={offset >= 0} onClick={() => setOffset(offset + 1)} className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-semibold disabled:opacity-40">ماه بعد</button>
      </div>
      {loadErr ? <p className="text-xs text-rose-300">{loadErr}</p> : loading ? (
        <div className="skeleton h-24 rounded-3xl" aria-label="در حال بارگذاری گزارش ماه" />
      ) : (
        <>
          <div>
            <div dir="ltr" className="text-xl font-extrabold tabular-nums text-right">{formatMoney(total, "IRT")}</div>
            <div className="text-[11px] text-zinc-400">مجموع {kind === "expense" ? "هزینه" : "درآمد"} ماه (تومان، {rows.length} تراکنش)</div>
          </div>
          <div className="flex gap-1.5" role="group" aria-label="نمودار روزانه یا هفتگی">
            {([["daily", "روزانه"], ["weekly", "هفتگی"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}
                className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${mode === k ? "bg-sky-600/25 border-sky-400 text-sky-100" : "border-zinc-700 text-zinc-300"}`}>{l}</button>
            ))}
          </div>
          {total === 0 ? <p className="text-xs text-zinc-400">در این ماه تراکنش تومانی ثبت نشده است.</p> : (
            <div className="flex items-end gap-1 h-24" dir="ltr">
              {bars.map((b, i) => (
                <div key={b.label} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                  <div title={`${b.label}: ${formatMoney(b.value, "IRT")}`} className="w-full rounded-t bg-sky-500/80"
                    style={{ height: `${b.value === 0 ? 2 : Math.max(3, (b.value / max) * 80)}px`, opacity: b.value === 0 ? 0.25 : 1 }} />
                  <span className="text-[10px] text-zinc-400 tabular-nums">
                    {mode === "weekly" || i === 0 || (i + 1) % 7 === 0 || i === bars.length - 1 ? b.label : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">دسته‌بندی</div>
            {cats.length === 0 && <p className="text-xs text-zinc-400">دسته‌ای نیست.</p>}
            {cats.map(({ cat, xs, v }) => (
              <div key={cat} className="space-y-1">
                <button type="button" aria-expanded={openCat === cat}
                  onClick={() => setOpenCat(openCat === cat ? null : cat)}
                  className="w-full min-h-11 flex items-center justify-between gap-2 text-xs text-right">
                  <span className="truncate">{cat} <span className="text-zinc-400">({xs.length}) {openCat === cat ? "▾" : "‹"}</span></span>
                  <span dir="ltr" className="tabular-nums font-semibold shrink-0">{formatMoney(v, "IRT")} • {total ? Math.round((v / total) * 100) : 0}٪</span>
                </button>
                <div className="progress"><i style={{ width: `${total ? (v / total) * 100 : 0}%` }} /></div>
                {openCat === cat && (
                  <div className="space-y-1 pt-1">
                    {[...xs].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).map((x) => (
                      <div key={x.id} className="flex items-center justify-between gap-2 text-[11px] glass-row rounded-xl px-3 py-2">
                        <span className="min-w-0 truncate">{formatDateShort(x.local_date)}{x.note ? ` • ${x.note}` : ""}</span>
                        <span dir="ltr" className="tabular-nums font-semibold shrink-0">{formatMoney(x.amount, "IRT")}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">هشتگ‌ها</div>
            {tags.length === 0
              ? <p className="text-xs text-zinc-400">هشتگی نیست؛ توی یادداشت تراکنش #هشتگ بزن تا اینجا جمع شود.</p>
              : tags.map(([tag, v]) => (
                <div key={tag} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate">{tag}</span>
                  <span dir="ltr" className="tabular-nums font-semibold shrink-0">{formatMoney(v, "IRT")} • {total ? Math.round((v / total) * 100) : 0}٪</span>
                </div>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
