import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, RefreshCw, Trash2, Upload } from "lucide-react";
import { api } from "../lib/api";
import { formatDateShort, formatMoney, toLocalDateString } from "../lib/format";
import {
  ACCOUNT_TYPE_LABEL, BUDGET_PERIOD_LABEL, KIND_LABEL, NECESSITY_LABEL,
  budgetPayload, budgetStatusLabel, canSaveTx, emptyBudgetForm, emptyTxForm,
  financeQuery, fromMinor, pctLabel, rangeForPreset, txPayload,
  type AccountType, type BudgetFormState, type BudgetPeriod, type FinAccount,
  type FinCurrency, type FinKind, type FinOverview, type Necessity,
  type RangePreset, type TxFormState,
} from "../lib/financeJournal";
import { BarChart, Sparkline } from "./charts";
import type { Toast } from "./healthPanels";
import { EmptyState, ErrorCard, JalaliDateInput, SectionTitle, Skeleton, SubmitButton, SuggestionInput } from "./ui";

/**
 * Finance journal V1.2.0 panel, mounted inside FinanceTab below the
 * legacy panels. Everything talks to /api/finance-journal/*; legacy
 * /api/finance data is the same finance_logs table, so old rows show up
 * here and new rows show up there. Necessity/emotion are user-set only
 * (empty = not recorded); suggestions appear only while typing.
 */

interface GroupRow { key: string; total_minor: number; count: number; share_pct: number | null }
interface OverviewRes {
  ok: true; from: string; to: string; currency: FinCurrency;
  overview: FinOverview; by_currency: FinOverview[];
  accounts: FinAccount[];
  insights: {
    income: { current_minor: number; previous_minor: number; delta_pct: number | null };
    expense: { current_minor: number; previous_minor: number; delta_pct: number | null };
    savings_rate_pct: { current: number | null; previous: number | null };
    biggest_category_changes: { category: string; current_minor: number; previous_minor: number }[];
    user_tagged_impulsive_minor: number; necessity_unset_minor: number; zero_income: boolean;
  };
  behavioral: {
    note: string;
    by_emotion_before: { emotion: string; total_minor: number; count: number; avg_urge_score: number | null }[];
    emotion_unrecorded: { count: number; total_minor: number };
    planned_minor: number; unplanned_minor: number; planned_unknown_minor: number;
  };
}
interface AnalyticsRes {
  ok: true;
  analytics: {
    expense_by_category: GroupRow[]; expense_by_subcategory: GroupRow[];
    income_by_category: GroupRow[]; expense_by_necessity: GroupRow[];
    expense_by_payment_method: GroupRow[];
    daily_series: { key: string; income_minor: number; expense_minor: number; net_minor: number }[];
    jalali_monthly_series: { key: string; income_minor: number; expense_minor: number; savings_rate_pct: number | null }[];
    top_expenses: { id: number | null; local_date: string; category: string; amount_minor: number; necessity: Necessity | null }[];
  };
  savings_goals: {
    id: number; name: string; currency: FinCurrency; progress_pct: number | null;
    remaining_minor: number; required_monthly_minor: number | null; eta_date: string | null;
    deadline: string | null; reached: boolean;
  }[];
}
interface BudgetView {
  id: number; name: string; category: string; subcategory: string;
  necessity: Necessity | null; currency: FinCurrency; period_type: BudgetPeriod;
  period_start: string; period_end: string; limit: number; spent: number;
  remaining: number; used_pct: number | null; status: string; alert: boolean;
  projected_spent: number | null; is_template: boolean; days_left: number;
  history: { period_start: string; period_end: string; limit: number; spent: number; used_pct: number | null }[];
}
interface ForecastRes {
  ok: true; currency: FinCurrency; horizon_days: number; observed_days: number;
  current_balance: number; expected_balance: number; low_balance: number;
  high_balance: number; expected_change: number;
  assumptions: string[]; uncertainty: string;
}
interface CrossRes {
  ok: true;
  expense_vs_mood: { r: number | null; n_days: number };
  expense_vs_sleep_quality: { r: number | null; n_days: number };
  expense_vs_activity_minutes: { r: number | null; n_days: number };
  expense_vs_trading_pnl: { r: number | null; n_days: number };
  trading: { pnl_usdt_total: number; double_count_warning: string | null; rule: string };
  note: string;
}
interface SuggestionsRes {
  ok: true; categories: string[]; subcategories: string[];
  payment_methods: string[]; merchants: string[]; emotions: string[];
}
interface ImportPreviewRes {
  ok: true; headers: string[]; mapping: Record<string, number>;
  total_rows: number; valid_count: number; duplicate_count: number;
  errors: { line: number; message: string }[];
  rows: { line: number; duplicate: boolean; local_date: string; kind: string; category: string; amount: number }[];
}

const inputCls = "input-base mt-1 min-h-11 w-full";
const labelCls = "text-[11px] text-zinc-400 block";
const btnCls = "min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-100 text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50";

function Fold({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="card p-4 space-y-3">
      <summary className="cursor-pointer text-sm font-bold min-h-11 flex items-center">{title}</summary>
      <div className="space-y-3 pt-1">{children}</div>
    </details>
  );
}

function GroupList({ title, rows, currency }: { title: string; rows: GroupRow[]; currency: FinCurrency }) {
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-bold text-zinc-300">{title}</div>
      {rows.slice(0, 8).map((r) => (
        <div key={r.key} className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 break-words">
            {r.key === "unset" ? "ضرورت ثبت‌نشده" : NECESSITY_LABEL[r.key as Necessity] ?? r.key}
            <span className="text-zinc-500"> • {r.count} مورد{r.share_pct !== null ? ` • ${r.share_pct}٪` : ""}</span>
          </span>
          <span dir="ltr" className="shrink-0 font-bold tabular-nums">
            {formatMoney(fromMinor(r.total_minor, currency), currency)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function FinanceJournalPanel({ onToast, onChanged }: { onToast: Toast; onChanged?: () => void }) {
  const today = toLocalDateString();
  const [preset, setPreset] = useState<RangePreset>("jalali_month");
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  const [currency, setCurrency] = useState<FinCurrency>("IRT");
  const range = useMemo(
    () => (preset === "custom" ? { from: customFrom, to: customTo } : rangeForPreset(preset, today)),
    [preset, customFrom, customTo, today]
  );
  const [overviewRes, setOverviewRes] = useState<OverviewRes | null>(null);
  const [analyticsRes, setAnalyticsRes] = useState<AnalyticsRes | null>(null);
  const [budgets, setBudgets] = useState<BudgetView[]>([]);
  const [forecastRes, setForecastRes] = useState<ForecastRes | null>(null);
  const [crossRes, setCrossRes] = useState<CrossRes | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestionsRes | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState(false);

  const [txForm, setTxForm] = useState<TxFormState>(() => emptyTxForm(today));
  const [budgetForm, setBudgetForm] = useState<BudgetFormState>(() => emptyBudgetForm(today));
  const [accountForm, setAccountForm] = useState({
    name: "", currency: "IRT" as FinCurrency, account_type: "bank" as AccountType,
    institution: "", opening_balance: "0",
  });
  const [reconcile, setReconcile] = useState<Record<number, string>>({});
  const [transfer, setTransfer] = useState({ from: "", to: "", fromAmount: "", toAmount: "", note: "" });
  const [horizon, setHorizon] = useState("30");
  const [multiplier, setMultiplier] = useState("");
  const [importText, setImportText] = useState("");
  const [importName, setImportName] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreviewRes | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setLoadErr("");
    const qs = financeQuery(range.from, range.to, currency);
    const [ov, an, bu, fo, cr, su] = await Promise.allSettled([
      api.get<OverviewRes>(`/api/finance-journal/overview?${qs}`),
      api.get<AnalyticsRes>(`/api/finance-journal/analytics?${qs}`),
      api.get<{ ok: true; items: BudgetView[] }>("/api/finance-journal/budgets"),
      api.get<ForecastRes>(`/api/finance-journal/forecast?currency=${currency}&horizon_days=${horizon || 30}${multiplier ? `&daily_net_multiplier=${multiplier}` : ""}`),
      api.get<CrossRes>(`/api/finance-journal/cross-journal?${qs}`),
      api.get<SuggestionsRes>("/api/finance-journal/suggestions"),
    ]);
    if (ov.status === "fulfilled") setOverviewRes(ov.value);
    else setLoadErr("ژورنال مالی بارگذاری نشد؛ اگر مهاجرت 0015 هنوز اجرا نشده، اول آن را اجرا کن.");
    if (an.status === "fulfilled") setAnalyticsRes(an.value);
    if (bu.status === "fulfilled") setBudgets(bu.value.items);
    if (fo.status === "fulfilled") setForecastRes(fo.value);
    if (cr.status === "fulfilled") setCrossRes(cr.value);
    if (su.status === "fulfilled") setSuggestions(su.value);
    setLoading(false);
  }, [range.from, range.to, currency, horizon, multiplier]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    try {
      await fn();
      onToast(okMsg);
      await load();
      onChanged?.();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "خطا", true);
    } finally { setBusy(false); }
  };

  const money = (minor: number, cur: FinCurrency = currency) => formatMoney(fromMinor(minor, cur), cur);
  const ov = overviewRes?.overview;
  const accounts = overviewRes?.accounts ?? [];
  const activeAccounts = accounts.filter((a) => a.is_active);
  const sug = (values: string[] | undefined) => (values ?? []).map((v) => ({ value: v }));

  return (
    <section className="space-y-3" aria-label="ژورنال مالی">
      <div className="card p-4 space-y-3">
        <SectionTitle>ژورنال مالی (V1.2.0)</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>بازه
            <select aria-label="بازه" className={inputCls} value={preset}
              onChange={(e) => setPreset(e.target.value as RangePreset)}>
              <option value="today">امروز</option>
              <option value="week">این هفته (شنبه تا جمعه)</option>
              <option value="jalali_month">این ماه شمسی</option>
              <option value="last_90">۹۰ روز اخیر</option>
              <option value="custom">سفارشی (شمسی)</option>
            </select>
          </label>
          <label className={labelCls}>ارز گزارش (ارزها با هم جمع نمی‌شوند)
            <select aria-label="ارز" className={inputCls} value={currency}
              onChange={(e) => setCurrency(e.target.value as FinCurrency)}>
              <option value="IRT">تومان</option><option value="USD">دلار</option><option value="USDT">USDT</option>
            </select>
          </label>
        </div>
        {preset === "custom" && (
          <div className="grid grid-cols-2 gap-2">
            <div><div className={labelCls}>از تاریخ شمسی</div>
              <JalaliDateInput ariaLabel="از تاریخ شمسی" value={customFrom} onChange={setCustomFrom} /></div>
            <div><div className={labelCls}>تا تاریخ شمسی</div>
              <JalaliDateInput ariaLabel="تا تاریخ شمسی" value={customTo} onChange={setCustomTo} /></div>
          </div>
        )}
        <p className="text-[11px] text-zinc-400">
          {formatDateShort(range.from)} تا {formatDateShort(range.to)}
        </p>
        {loading && <Skeleton rows={3} />}
        {loadErr && <ErrorCard message={loadErr} onRetry={() => void load()} />}
        {ov && (
          <>
            <div className="grid grid-cols-2 gap-2 text-center">
              {[
                ["درآمد", money(ov.income_minor), "text-emerald-300"],
                ["خرج", money(ov.expense_minor), "text-rose-300"],
                ["پس‌انداز", money(ov.saving_minor), "text-sky-300"],
                ["خالص (درآمد−خرج)", money(ov.net_minor), ov.net_minor >= 0 ? "text-emerald-300" : "text-rose-300"],
                ["نرخ پس‌انداز", pctLabel(ov.savings_rate_pct), "text-zinc-100"],
                ["نرخ خالص", pctLabel(ov.net_rate_pct), "text-zinc-100"],
              ].map(([label, value, cls]) => (
                <div key={label} className="glass-row rounded-2xl p-3">
                  <div className="text-[11px] text-zinc-400">{label}</div>
                  <div dir="ltr" className={`font-bold tabular-nums ${cls}`}>{value}</div>
                </div>
              ))}
            </div>
            <p className="text-[11px] leading-5 text-zinc-500">
              فرمول‌ها: خالص = درآمد − خرج؛ نرخ پس‌انداز = پس‌انداز ÷ درآمد؛ نرخ خالص = خالص ÷ درآمد.
              اگر درآمد دوره صفر باشد نرخ‌ها «—» هستند، نه صفر یا بی‌نهایت.
              انتقال‌های داخلی ({ov.transfer_count} پا) در درآمد/خرج حساب نشده‌اند.
            </p>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {overviewRes!.by_currency.map((c) => (
                <span key={c.currency} className="rounded-full border border-white/10 px-2.5 py-1">
                  {c.currency}: خالص <b dir="ltr" className="tabular-nums">{money(c.net_minor, c.currency)}</b>
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      <Fold title="ثبت تراکنش با جزئیات (زیردسته، ضرورت، احساس، تبدیل ارز)" open>
        <div className="grid grid-cols-3 gap-2">
          {(Object.keys(KIND_LABEL) as FinKind[]).map((k) => (
            <button key={k} type="button" aria-pressed={txForm.kind === k}
              onClick={() => setTxForm({ ...txForm, kind: k })}
              className={`min-h-11 rounded-xl text-sm font-bold ${txForm.kind === k ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-300"}`}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>مبلغ
            <input aria-label="مبلغ" inputMode="decimal" className={inputCls} value={txForm.amount}
              onChange={(e) => setTxForm({ ...txForm, amount: e.target.value })} /></label>
          <label className={labelCls}>ارز
            <select aria-label="ارز تراکنش" className={inputCls} value={txForm.currency}
              onChange={(e) => setTxForm({ ...txForm, currency: e.target.value as FinCurrency })}>
              <option value="IRT">تومان</option><option value="USD">دلار</option><option value="USDT">USDT</option>
            </select></label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><div className={labelCls}>دسته (پیشنهاد فقط هنگام تایپ)</div>
            <SuggestionInput onlyWhileTyping ariaLabel="دسته" placeholder="دسته را تایپ کن"
              value={txForm.category} onChange={(v) => setTxForm({ ...txForm, category: v })}
              suggestions={sug(suggestions?.categories)} /></div>
          <div><div className={labelCls}>زیردسته (اختیاری)</div>
            <SuggestionInput onlyWhileTyping ariaLabel="زیردسته" placeholder="زیردسته را تایپ کن"
              value={txForm.subcategory} onChange={(v) => setTxForm({ ...txForm, subcategory: v })}
              suggestions={sug(suggestions?.subcategories)} /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>حساب
            <select aria-label="حساب" className={inputCls} value={txForm.accountId}
              onChange={(e) => setTxForm({ ...txForm, accountId: e.target.value })}>
              <option value="">بدون حساب</option>
              {activeAccounts.filter((a) => a.currency === txForm.currency).map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({ACCOUNT_TYPE_LABEL[a.account_type]})</option>
              ))}
            </select></label>
          <div><div className={labelCls}>روش پرداخت</div>
            <SuggestionInput onlyWhileTyping ariaLabel="روش پرداخت" placeholder="مثلاً کارت"
              value={txForm.paymentMethod} onChange={(v) => setTxForm({ ...txForm, paymentMethod: v })}
              suggestions={sug(suggestions?.payment_methods)} /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>ضرورت — فقط انتخاب خودت؛ خالی یعنی ثبت نشده
            <select aria-label="ضرورت" className={inputCls} value={txForm.necessity}
              onChange={(e) => setTxForm({ ...txForm, necessity: e.target.value as Necessity | "" })}>
              <option value="">ثبت نشده</option>
              {(Object.keys(NECESSITY_LABEL) as Necessity[]).map((n) => (
                <option key={n} value={n}>{NECESSITY_LABEL[n]}</option>
              ))}
            </select></label>
          <label className={labelCls}>تکرار
            <select aria-label="تکرار" className={inputCls} value={txForm.recurring}
              onChange={(e) => setTxForm({ ...txForm, recurring: e.target.value as TxFormState["recurring"] })}>
              <option value="">بدون تکرار</option><option value="daily">روزانه</option>
              <option value="weekly">هفتگی</option><option value="monthly">ماهانه</option>
            </select></label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><div className={labelCls}>احساس قبل (اختیاری، فقط نوشته خودت)</div>
            <SuggestionInput onlyWhileTyping ariaLabel="احساس قبل" placeholder="احساس را تایپ کن"
              value={txForm.emotionBefore} onChange={(v) => setTxForm({ ...txForm, emotionBefore: v })}
              suggestions={sug(suggestions?.emotions)} /></div>
          <div><div className={labelCls}>احساس بعد (اختیاری)</div>
            <SuggestionInput onlyWhileTyping ariaLabel="احساس بعد" placeholder="احساس را تایپ کن"
              value={txForm.emotionAfter} onChange={(v) => setTxForm({ ...txForm, emotionAfter: v })}
              suggestions={sug(suggestions?.emotions)} /></div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label className={labelCls}>شدت میل ۱ تا ۱۰
            <input aria-label="شدت میل" inputMode="numeric" className={inputCls} value={txForm.urgeScore}
              onChange={(e) => setTxForm({ ...txForm, urgeScore: e.target.value })} /></label>
          <label className={labelCls}>برنامه‌ریزی‌شده؟
            <select aria-label="برنامه‌ریزی‌شده" className={inputCls} value={txForm.planned}
              onChange={(e) => setTxForm({ ...txForm, planned: e.target.value as TxFormState["planned"] })}>
              <option value="">ثبت نشده</option><option value="yes">بله</option><option value="no">نه</option>
            </select></label>
          <div><div className={labelCls}>فروشنده/مکان</div>
            <SuggestionInput onlyWhileTyping ariaLabel="فروشنده" placeholder="تایپ کن"
              value={txForm.merchant} onChange={(v) => setTxForm({ ...txForm, merchant: v })}
              suggestions={sug(suggestions?.merchants)} /></div>
        </div>
        <div>
          <div className={labelCls}>تاریخ شمسی</div>
          <JalaliDateInput ariaLabel="تاریخ شمسی تراکنش" value={txForm.localDate}
            onChange={(v) => setTxForm({ ...txForm, localDate: v })} />
        </div>
        <label className="flex items-center gap-2 text-xs text-zinc-300 min-h-11">
          <input type="checkbox" checked={txForm.useConversion}
            onChange={(e) => setTxForm({ ...txForm, useConversion: e.target.checked })} />
          مبلغ اصلی با ارز دیگر پرداخت شده (مبلغ اصلی + نرخ + مبلغ نرمال‌شده جدا ذخیره می‌شود)
        </label>
        {txForm.useConversion && (
          <div className="grid grid-cols-2 gap-2">
            <label className={labelCls}>مبلغ اصلی
              <input aria-label="مبلغ اصلی" inputMode="decimal" className={inputCls} value={txForm.originalAmount}
                onChange={(e) => setTxForm({ ...txForm, originalAmount: e.target.value })} /></label>
            <label className={labelCls}>ارز اصلی
              <select aria-label="ارز اصلی" className={inputCls} value={txForm.originalCurrency}
                onChange={(e) => setTxForm({ ...txForm, originalCurrency: e.target.value as FinCurrency })}>
                <option value="IRT">تومان</option><option value="USD">دلار</option><option value="USDT">USDT</option>
              </select></label>
            <label className={labelCls}>نرخ (واحد ارز نرمال به ازای ۱ واحد ارز اصلی)
              <input aria-label="نرخ تبدیل" inputMode="decimal" className={inputCls} value={txForm.fxRate}
                onChange={(e) => setTxForm({ ...txForm, fxRate: e.target.value })} /></label>
            <label className={labelCls}>ارز نرمال‌شده
              <select aria-label="ارز نرمال‌شده" className={inputCls} value={txForm.normalizedCurrency}
                onChange={(e) => setTxForm({ ...txForm, normalizedCurrency: e.target.value as FinCurrency })}>
                <option value="IRT">تومان</option><option value="USD">دلار</option><option value="USDT">USDT</option>
              </select></label>
          </div>
        )}
        <label className={labelCls}>توضیح
          <input aria-label="توضیح" className={inputCls} value={txForm.note}
            onChange={(e) => setTxForm({ ...txForm, note: e.target.value })} /></label>
        <SubmitButton disabled={busy || !canSaveTx(txForm)}
          onClick={() => void act(async () => {
            await api.post("/api/finance-journal/transactions", txPayload(txForm));
            setTxForm(emptyTxForm(today));
          }, "تراکنش ثبت شد")}>
          ثبت تراکنش
        </SubmitButton>
      </Fold>

      <Fold title="حساب‌ها، موجودی و مغایرت‌گیری">
        {accounts.length === 0 && <EmptyState title="حسابی نیست" hint="اولین حساب را پایین بساز." />}
        {accounts.map((a) => (
          <div key={a.id} className="glass-row rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold">{a.name}
                <span className="text-zinc-400"> • {ACCOUNT_TYPE_LABEL[a.account_type]}{a.institution ? ` • ${a.institution}` : ""}{a.is_active ? "" : " • غیرفعال"}</span>
              </span>
              <span dir="ltr" className="font-bold tabular-nums">{formatMoney(a.balance, a.currency)}</span>
            </div>
            <div className="text-[11px] text-zinc-500">
              موجودی اول دوره: <span dir="ltr" className="tabular-nums">{formatMoney(a.opening_balance, a.currency)}</span>
              {a.last_reconciled_at
                ? ` • آخرین مغایرت‌گیری: ${formatDateShort(a.last_reconciled_at)} (${a.reconciled_balance !== null ? formatMoney(a.reconciled_balance, a.currency) : "—"})`
                : " • هنوز مغایرت‌گیری نشده"}
            </div>
            <div className="flex gap-2">
              <input aria-label={`موجودی واقعی ${a.name}`} inputMode="decimal" placeholder="موجودی واقعی (صورت‌حساب)"
                className="input-base min-h-11 flex-1" value={reconcile[a.id] ?? ""}
                onChange={(e) => setReconcile({ ...reconcile, [a.id]: e.target.value })} />
              <button type="button" className={btnCls} disabled={busy || !reconcile[a.id]}
                onClick={() => void act(async () => {
                  const res = await api.post<{ difference: number }>(
                    `/api/finance-journal/accounts/${a.id}/reconcile`,
                    { statement_balance: Number(reconcile[a.id]), create_adjustment: true });
                  onToast(res.difference === 0 ? "مغایرتی نبود" : `اختلاف ${formatMoney(res.difference, a.currency)} با تراکنش تعدیل ثبت شد`);
                }, "مغایرت‌گیری انجام شد")}>
                مغایرت‌گیری
              </button>
            </div>
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>نام حساب جدید
            <input aria-label="نام حساب" className={inputCls} value={accountForm.name}
              onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} /></label>
          <label className={labelCls}>نوع حساب
            <select aria-label="نوع حساب" className={inputCls} value={accountForm.account_type}
              onChange={(e) => setAccountForm({ ...accountForm, account_type: e.target.value as AccountType })}>
              {(Object.keys(ACCOUNT_TYPE_LABEL) as AccountType[]).map((t) => (
                <option key={t} value={t}>{ACCOUNT_TYPE_LABEL[t]}</option>
              ))}
            </select></label>
          <label className={labelCls}>ارز حساب
            <select aria-label="ارز حساب" className={inputCls} value={accountForm.currency}
              onChange={(e) => setAccountForm({ ...accountForm, currency: e.target.value as FinCurrency })}>
              <option value="IRT">تومان</option><option value="USD">دلار</option><option value="USDT">USDT</option>
            </select></label>
          <label className={labelCls}>موجودی اول دوره
            <input aria-label="موجودی اول دوره" inputMode="decimal" className={inputCls} value={accountForm.opening_balance}
              onChange={(e) => setAccountForm({ ...accountForm, opening_balance: e.target.value })} /></label>
          <label className={labelCls}>بانک/مؤسسه (اختیاری)
            <input aria-label="مؤسسه" className={inputCls} value={accountForm.institution}
              onChange={(e) => setAccountForm({ ...accountForm, institution: e.target.value })} /></label>
        </div>
        <button type="button" className={btnCls} disabled={busy || !accountForm.name.trim()}
          onClick={() => void act(() => api.post("/api/finance-journal/accounts", {
            ...accountForm, opening_balance: Number(accountForm.opening_balance) || 0,
          }), "حساب ساخته شد")}>
          ساخت حساب
        </button>
      </Fold>

      <Fold title="انتقال بین حساب‌ها (درآمد/خرج نیست)">
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>از حساب
            <select aria-label="حساب مبدأ" className={inputCls} value={transfer.from}
              onChange={(e) => setTransfer({ ...transfer, from: e.target.value })}>
              <option value="">انتخاب کن</option>
              {activeAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
            </select></label>
          <label className={labelCls}>به حساب
            <select aria-label="حساب مقصد" className={inputCls} value={transfer.to}
              onChange={(e) => setTransfer({ ...transfer, to: e.target.value })}>
              <option value="">انتخاب کن</option>
              {activeAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
            </select></label>
          <label className={labelCls}>مبلغ مبدأ
            <input aria-label="مبلغ مبدأ" inputMode="decimal" className={inputCls} value={transfer.fromAmount}
              onChange={(e) => setTransfer({ ...transfer, fromAmount: e.target.value })} /></label>
          <label className={labelCls}>مبلغ مقصد (اگر ارزها فرق دارند لازم است؛ نرخ حدس زده نمی‌شود)
            <input aria-label="مبلغ مقصد" inputMode="decimal" className={inputCls} value={transfer.toAmount}
              onChange={(e) => setTransfer({ ...transfer, toAmount: e.target.value })} /></label>
        </div>
        <button type="button" className={btnCls}
          disabled={busy || !transfer.from || !transfer.to || transfer.from === transfer.to || !transfer.fromAmount}
          onClick={() => void act(() => api.post("/api/finance-journal/transfer", {
            from_account_id: Number(transfer.from), to_account_id: Number(transfer.to),
            from_amount: Number(transfer.fromAmount),
            ...(transfer.toAmount ? { to_amount: Number(transfer.toAmount) } : {}),
            note: transfer.note,
          }), "انتقال ثبت شد؛ در درآمد/خرج حساب نمی‌شود")}>
          ثبت انتقال
        </button>
      </Fold>

      <Fold title="بودجه‌ها، هشدار و قالب">
        {budgets.filter((b) => b.alert && !b.is_template).map((b) => (
          <div key={`alert-${b.id}`} className="flex items-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
            <span>بودجه «{b.name || b.category || "کلی"}» {budgetStatusLabel(b.status)}: {formatMoney(b.spent, b.currency)} از {formatMoney(b.limit, b.currency)} ({b.used_pct ?? "—"}٪)</span>
          </div>
        ))}
        {budgets.length === 0 && <EmptyState title="بودجه‌ای نیست" hint="روزانه، هفتگی، ماهانه شمسی یا سفارشی بساز." />}
        {budgets.map((b) => (
          <div key={b.id} className="glass-row rounded-2xl p-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">{b.name || b.category || "بودجه کلی"}{b.is_template ? " (قالب)" : ""}
                <span className="text-zinc-400"> • {BUDGET_PERIOD_LABEL[b.period_type]}</span></span>
              <span className={b.status === "over" ? "text-rose-300 font-bold" : b.status === "warning" ? "text-amber-300 font-bold" : "text-emerald-300 font-bold"}>
                {budgetStatusLabel(b.status)}
              </span>
            </div>
            <div className="h-2 rounded-full bg-zinc-800 overflow-hidden" role="progressbar"
              aria-valuenow={Math.min(100, b.used_pct ?? 0)} aria-valuemin={0} aria-valuemax={100}>
              <div className={`h-full ${b.status === "over" ? "bg-rose-500" : b.status === "warning" ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${Math.min(100, b.used_pct ?? 0)}%` }} />
            </div>
            <div className="text-zinc-400 leading-5">
              {formatDateShort(b.period_start)} تا {formatDateShort(b.period_end)} • خرج‌شده{" "}
              <b dir="ltr" className="tabular-nums text-zinc-100">{formatMoney(b.spent, b.currency)}</b> از{" "}
              <span dir="ltr" className="tabular-nums">{formatMoney(b.limit, b.currency)}</span> ({b.used_pct ?? "—"}٪)
              • باقی‌مانده <span dir="ltr" className="tabular-nums">{formatMoney(b.remaining, b.currency)}</span>
              {b.projected_spent !== null && <> • پیش‌بینی پایان دوره <span dir="ltr" className="tabular-nums">{formatMoney(b.projected_spent, b.currency)}</span></>}
              {" "}• {b.days_left} روز مانده
            </div>
            {b.history.length > 0 && (
              <div className="text-[11px] text-zinc-500">
                سابقه: {b.history.map((h) => `${formatDateShort(h.period_start)}: ${formatMoney(h.spent, b.currency)}/${formatMoney(h.limit, b.currency)}`).join(" • ")}
              </div>
            )}
            <div className="flex gap-2">
              {b.is_template && (
                <button type="button" className={btnCls} disabled={busy}
                  onClick={() => void act(() => api.post(`/api/finance-journal/budgets/${b.id}/apply-template`), "بودجه از قالب ساخته شد")}>
                  ساخت از قالب
                </button>
              )}
              <button type="button" className={btnCls} disabled={busy} aria-label="حذف بودجه"
                onClick={() => void act(() => api.del(`/api/finance-journal/budgets/${b.id}`), "بودجه حذف شد")}>
                <Trash2 className="w-4 h-4" /> حذف
              </button>
            </div>
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>نام بودجه
            <input aria-label="نام بودجه" className={inputCls} value={budgetForm.name}
              onChange={(e) => setBudgetForm({ ...budgetForm, name: e.target.value })} /></label>
          <div><div className={labelCls}>دسته (خالی = همه خرج‌ها)</div>
            <SuggestionInput onlyWhileTyping ariaLabel="دسته بودجه" placeholder="دسته را تایپ کن"
              value={budgetForm.category} onChange={(v) => setBudgetForm({ ...budgetForm, category: v })}
              suggestions={sug(suggestions?.categories)} /></div>
          <label className={labelCls}>دوره
            <select aria-label="دوره بودجه" className={inputCls} value={budgetForm.periodType}
              onChange={(e) => setBudgetForm({ ...budgetForm, periodType: e.target.value as BudgetPeriod })}>
              {(Object.keys(BUDGET_PERIOD_LABEL) as BudgetPeriod[]).map((p) => (
                <option key={p} value={p}>{BUDGET_PERIOD_LABEL[p]}</option>
              ))}
            </select></label>
          <label className={labelCls}>سقف
            <input aria-label="سقف بودجه" inputMode="decimal" className={inputCls} value={budgetForm.limit}
              onChange={(e) => setBudgetForm({ ...budgetForm, limit: e.target.value })} /></label>
          <label className={labelCls}>آستانه هشدار (٪)
            <input aria-label="آستانه هشدار" inputMode="numeric" className={inputCls} value={budgetForm.alertThresholdPct}
              onChange={(e) => setBudgetForm({ ...budgetForm, alertThresholdPct: e.target.value })} /></label>
          <label className={labelCls}>ضرورت (اختیاری)
            <select aria-label="ضرورت بودجه" className={inputCls} value={budgetForm.necessity}
              onChange={(e) => setBudgetForm({ ...budgetForm, necessity: e.target.value as Necessity | "" })}>
              <option value="">همه</option>
              {(Object.keys(NECESSITY_LABEL) as Necessity[]).map((n) => (
                <option key={n} value={n}>{NECESSITY_LABEL[n]}</option>
              ))}
            </select></label>
        </div>
        {budgetForm.periodType === "custom" && (
          <div className="grid grid-cols-2 gap-2">
            <div><div className={labelCls}>شروع شمسی</div>
              <JalaliDateInput ariaLabel="شروع بودجه" value={budgetForm.periodStart}
                onChange={(v) => setBudgetForm({ ...budgetForm, periodStart: v })} /></div>
            <div><div className={labelCls}>پایان شمسی</div>
              <JalaliDateInput ariaLabel="پایان بودجه" value={budgetForm.periodEnd}
                onChange={(v) => setBudgetForm({ ...budgetForm, periodEnd: v })} /></div>
          </div>
        )}
        <div className="flex flex-wrap gap-3 text-xs text-zinc-300">
          <label className="flex items-center gap-2 min-h-11">
            <input type="checkbox" checked={budgetForm.isTemplate}
              onChange={(e) => setBudgetForm({ ...budgetForm, isTemplate: e.target.checked })} /> قالب باشد
          </label>
          <label className="flex items-center gap-2 min-h-11">
            <input type="checkbox" checked={budgetForm.rollover}
              onChange={(e) => setBudgetForm({ ...budgetForm, rollover: e.target.checked })} /> مانده دوره قبل منتقل شود
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} disabled={busy || !budgetForm.limit}
            onClick={() => void act(async () => {
              await api.post("/api/finance-journal/budgets", budgetPayload(budgetForm));
              setBudgetForm(emptyBudgetForm(today));
            }, "بودجه ساخته شد")}>
            ساخت بودجه
          </button>
          <button type="button" className={btnCls} disabled={busy}
            onClick={() => void act(() => api.post("/api/finance-journal/budgets/history/snapshot"), "سابقه دوره جاری بودجه‌ها ثبت شد")}>
            <RefreshCw className="w-4 h-4" /> ثبت سابقه دوره جاری
          </button>
        </div>
      </Fold>

      <Fold title="تحلیل، نمودار و هدف‌های پس‌انداز">
        {analyticsRes ? (
          <>
            <div className="text-xs font-bold text-zinc-300">خرج روزانه دوره</div>
            <BarChart points={analyticsRes.analytics.daily_series.map((d) => ({
              label: formatDateShort(d.key), value: fromMinor(d.expense_minor, currency),
            }))} format={(v) => formatMoney(v, currency)} />
            <div className="text-xs font-bold text-zinc-300">خالص روزانه دوره</div>
            <Sparkline points={analyticsRes.analytics.daily_series.map((d) => ({
              label: formatDateShort(d.key), value: fromMinor(d.net_minor, currency),
            }))} format={(v) => formatMoney(v, currency)} />
            <GroupList title="خرج بر اساس دسته" rows={analyticsRes.analytics.expense_by_category} currency={currency} />
            <GroupList title="خرج بر اساس زیردسته" rows={analyticsRes.analytics.expense_by_subcategory} currency={currency} />
            <GroupList title="درآمد بر اساس منبع" rows={analyticsRes.analytics.income_by_category} currency={currency} />
            <GroupList title="خرج بر اساس ضرورت (فقط انتخاب خودت)" rows={analyticsRes.analytics.expense_by_necessity} currency={currency} />
            <GroupList title="خرج بر اساس روش پرداخت" rows={analyticsRes.analytics.expense_by_payment_method} currency={currency} />
            {analyticsRes.analytics.jalali_monthly_series.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-zinc-300">ماه‌های شمسی</div>
                {analyticsRes.analytics.jalali_monthly_series.map((m) => (
                  <div key={m.key} className="flex justify-between gap-2 text-xs">
                    <span>{m.key}</span>
                    <span dir="ltr" className="tabular-nums">
                      +{formatMoney(fromMinor(m.income_minor, currency), currency)} / −{formatMoney(fromMinor(m.expense_minor, currency), currency)}
                      {" "}• پس‌انداز {pctLabel(m.savings_rate_pct)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {analyticsRes.savings_goals.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-zinc-300">هدف‌های پس‌انداز</div>
                {analyticsRes.savings_goals.map((g) => (
                  <div key={g.id} className="text-xs leading-5">
                    {g.name}: {g.progress_pct ?? "—"}٪
                    {g.reached ? " • رسیده" : ` • مانده ${formatMoney(fromMinor(g.remaining_minor, g.currency), g.currency)}`}
                    {g.required_monthly_minor !== null && ` • ماهانه لازم تا سررسید: ${formatMoney(fromMinor(g.required_monthly_minor, g.currency), g.currency)}`}
                    {g.eta_date && ` • رسیدن تقریبی: ${formatDateShort(g.eta_date)}`}
                  </div>
                ))}
              </div>
            )}
          </>
        ) : <EmptyState title="تحلیلی نیست" hint="در این بازه داده‌ای برای تحلیل نیست." />}
      </Fold>

      <Fold title="رفتار خرج، بینش دوره و ارتباط با ژورنال‌های دیگر">
        {overviewRes && (
          <>
            <p className="text-[11px] text-zinc-500">{overviewRes.behavioral.note}</p>
            {overviewRes.behavioral.by_emotion_before.map((e) => (
              <div key={e.emotion} className="flex justify-between gap-2 text-xs">
                <span>احساس «{e.emotion}» • {e.count} خرج{e.avg_urge_score !== null ? ` • میل میانگین ${e.avg_urge_score}` : ""}</span>
                <span dir="ltr" className="font-bold tabular-nums">{money(e.total_minor)}</span>
              </div>
            ))}
            <div className="text-xs text-zinc-400 leading-6">
              احساس ثبت‌نشده: {overviewRes.behavioral.emotion_unrecorded.count} خرج ({money(overviewRes.behavioral.emotion_unrecorded.total_minor)}) •
              برنامه‌ریزی‌شده: {money(overviewRes.behavioral.planned_minor)} •
              بدون برنامه: {money(overviewRes.behavioral.unplanned_minor)} •
              نامشخص: {money(overviewRes.behavioral.planned_unknown_minor)}
            </div>
            <div className="text-xs leading-6">
              <b>بینش دوره (با مبلغ واقعی):</b> درآمد {money(overviewRes.insights.income.current_minor)}
              {" "}(دوره قبل {money(overviewRes.insights.income.previous_minor)})، خرج {money(overviewRes.insights.expense.current_minor)}
              {" "}(دوره قبل {money(overviewRes.insights.expense.previous_minor)})،
              نرخ پس‌انداز {pctLabel(overviewRes.insights.savings_rate_pct.current)}
              {" "}(قبل {pctLabel(overviewRes.insights.savings_rate_pct.previous)}).
              خرج تکانشیِ برچسب‌خورده توسط خودت: {money(overviewRes.insights.user_tagged_impulsive_minor)}؛
              ضرورت ثبت‌نشده: {money(overviewRes.insights.necessity_unset_minor)}.
            </div>
            {overviewRes.insights.biggest_category_changes.slice(0, 3).map((c) => (
              <div key={c.category} className="flex justify-between gap-2 text-xs">
                <span>{c.category}</span>
                <span dir="ltr" className="tabular-nums">{money(c.previous_minor)} ← {money(c.current_minor)}</span>
              </div>
            ))}
          </>
        )}
        {crossRes && (
          <div className="space-y-1.5 text-xs leading-6">
            <div className="font-bold text-zinc-300">همبستگی خرج روزانه با ژورنال‌های دیگر (توصیفی، نه علت)</div>
            {[
              ["حال کلی (ژورنال احساسی)", crossRes.expense_vs_mood],
              ["کیفیت خواب", crossRes.expense_vs_sleep_quality],
              ["دقیقه فعالیت", crossRes.expense_vs_activity_minutes],
              ["سود/زیان ترید (دفتر جدا)", crossRes.expense_vs_trading_pnl],
            ].map(([label, v]) => {
              const val = v as { r: number | null; n_days: number };
              return (
                <div key={label as string} className="flex justify-between gap-2">
                  <span>{label as string}</span>
                  <span dir="ltr" className="tabular-nums">{val.r === null ? "داده کافی نیست" : `r=${val.r}`} (n={val.n_days} روز)</span>
                </div>
              );
            })}
            <p className="text-zinc-400">{crossRes.trading.rule} سود ترید دوره: <span dir="ltr" className="tabular-nums">{crossRes.trading.pnl_usdt_total} USDT</span></p>
            {crossRes.trading.double_count_warning && (
              <p className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3">{crossRes.trading.double_count_warning}</p>
            )}
            <p className="text-[11px] text-zinc-500">{crossRes.note}</p>
          </div>
        )}
      </Fold>

      <Fold title="پیش‌بینی موجودی (با فرض و عدم‌قطعیت)">
        <div className="grid grid-cols-2 gap-2">
          <label className={labelCls}>افق (روز)
            <input aria-label="افق پیش‌بینی" inputMode="numeric" className={inputCls} value={horizon}
              onChange={(e) => setHorizon(e.target.value)} /></label>
          <label className={labelCls}>ضریب فرضی میانگین روزانه (اختیاری، مثلاً 0.8)
            <input aria-label="ضریب فرضی" inputMode="decimal" className={inputCls} value={multiplier}
              onChange={(e) => setMultiplier(e.target.value)} /></label>
        </div>
        <button type="button" className={btnCls} disabled={busy} onClick={() => void load()}>
          محاسبه دوباره
        </button>
        {forecastRes && (
          <div className="text-xs leading-6 space-y-1.5">
            <div>موجودی فعلی حساب‌های {currency}: <b dir="ltr" className="tabular-nums">{formatMoney(forecastRes.current_balance, currency)}</b></div>
            <div>پیش‌بینی {forecastRes.horizon_days} روزه: <b dir="ltr" className="tabular-nums">{formatMoney(forecastRes.expected_balance, currency)}</b>
              {" "}(تغییر {formatMoney(forecastRes.expected_change, currency)})</div>
            <div>بازه عدم‌قطعیت: <span dir="ltr" className="tabular-nums">{formatMoney(forecastRes.low_balance, currency)} تا {formatMoney(forecastRes.high_balance, currency)}</span>
              {" "}• بر اساس {forecastRes.observed_days} روز مشاهده</div>
            <ul className="list-disc pr-5 text-zinc-400">
              {forecastRes.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
            <p className="text-amber-200">{forecastRes.uncertainty}</p>
          </div>
        )}
      </Fold>

      <Fold title="ورود و خروج CSV">
        <p className="text-[11px] leading-5 text-zinc-500">
          ورود: CSV یا TSV با سرستون فارسی/انگلیسی؛ تاریخ شمسی (۱۴۰۵/۱۰/۰۸) یا میلادی؛
          اول پیش‌نمایش و اعتبارسنجی و تشخیص تکراری، بعد ثبت. نگاشت ستون‌ها خودکار پیشنهاد می‌شود.
          خروج: CSV (با BOM، در اکسل درست باز می‌شود) یا TSV. فایل واقعی اکسل (.xlsx) ساخته نمی‌شود،
          چون کتابخانه صفحه‌گسترده در برنامه نیست؛ CSV را اکسل مستقیم باز می‌کند.
        </p>
        <label className={labelCls}>فایل CSV/TSV
          <input aria-label="فایل ورود" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values"
            className={inputCls}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setImportName(file.name);
              void file.text().then(setImportText);
            }} /></label>
        <label className={labelCls}>یا متن CSV را بچسبان
          <textarea aria-label="متن CSV" className="input-base mt-1 min-h-24 w-full" dir="ltr"
            value={importText} onChange={(e) => setImportText(e.target.value)}
            placeholder={"local_date,kind,category,amount\n2026-12-29,expense,غذا,250000"} /></label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} disabled={busy || !importText.trim()}
            onClick={() => void act(async () => {
              setImportPreview(await api.post<ImportPreviewRes>("/api/finance-journal/import/preview",
                { csv: importText, filename: importName }));
            }, "پیش‌نمایش آماده شد")}>
            <Upload className="w-4 h-4" /> پیش‌نمایش و اعتبارسنجی
          </button>
          <button type="button" className={btnCls} disabled={busy || !importPreview}
            onClick={() => void act(async () => {
              const res = await api.post<{ imported: number; skipped_duplicates: number }>(
                "/api/finance-journal/import", { csv: importText, filename: importName, skip_duplicates: true });
              onToast(`${res.imported} تراکنش وارد شد؛ ${res.skipped_duplicates} تکراری رد شد`);
              setImportPreview(null); setImportText("");
            }, "ورود انجام شد")}>
            ثبت ردیف‌های معتبر (تکراری‌ها رد شوند)
          </button>
        </div>
        {importPreview && (
          <div className="text-xs leading-6">
            <div>کل ردیف‌ها: {importPreview.total_rows} • معتبر: {importPreview.valid_count} •
              تکراری: {importPreview.duplicate_count} • خطا: {importPreview.errors.length}</div>
            <div className="text-zinc-400" dir="ltr">
              mapping: {Object.entries(importPreview.mapping).map(([f, i]) => `${f}=${importPreview.headers[i] ?? i}`).join(", ")}
            </div>
            {importPreview.errors.slice(0, 8).map((e) => (
              <div key={e.line} className="text-rose-300">خط {e.line}: {e.message}</div>
            ))}
            {importPreview.rows.slice(0, 8).map((r) => (
              <div key={r.line} className="flex justify-between gap-2">
                <span>{formatDateShort(r.local_date)} • {r.category}{r.duplicate ? " • تکراری" : ""}</span>
                <span dir="ltr" className="tabular-nums">{r.amount.toLocaleString("en-US")}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls}
            onClick={() => void act(() => api.downloadCsv(
              `/api/finance-journal/export?from=${range.from}&to=${range.to}&format=csv`,
              `finance_${range.from}_${range.to}.csv`), "فایل CSV دانلود شد")}>
            <Download className="w-4 h-4" /> خروجی CSV بازه
          </button>
          <button type="button" className={btnCls}
            onClick={() => void act(() => api.downloadCsv(
              `/api/finance-journal/export?from=${range.from}&to=${range.to}&format=tsv`,
              `finance_${range.from}_${range.to}.tsv`), "فایل TSV دانلود شد")}>
            <Download className="w-4 h-4" /> خروجی TSV بازه
          </button>
        </div>
      </Fold>
    </section>
  );
}
