import React, { useCallback, useEffect, useRef, useState } from "react";
import { Trash2, Pencil, ChevronDown, Clock, X } from "lucide-react";
import { api } from "../lib/api";
import { datetimeLocalValue, formatDateFull, formatDateShort, formatMoney, formatTime, fromDatetimeLocal, getAppTimezone, timezoneLabel } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { FinanceLog } from "../types";
import { DraftIndicator, JalaliDateInput, LiveClock, SectionTitle, SubmitButton, SuggestionInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";
import { FinanceInsights, FinanceMonthlyReport } from "../components/moneyPanels";
import { FinanceJournalPanel } from "../components/financeJournal";
import { normalizeNumericText, requiredNumber } from "../lib/numbers";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

interface FinanceTotal {
  currency: "IRT" | "USD" | "USDT";
  kind: "expense" | "income" | "saving";
  total: number;
}
interface FinanceCategoryTotal extends FinanceTotal { category: string }

const PAGE = 30;
const KIND_LABEL: Record<FinanceLog["kind"], string> = {
  expense: "خرج", income: "درآمد", saving: "پس‌انداز",
};

const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");


export function FinanceTab({ onToast }: { onToast: ToastFn }) {
  const tz = getAppTimezone();
  const [range, setRange] = useState<"today" | "week" | "month" | "all">("month");
  const [items, setItems] = useState<FinanceLog[]>([]);
  const [totals, setTotals] = useState<FinanceTotal[]>([]);
  const [categories, setCategories] = useState<FinanceCategoryTotal[]>([]);
  const [lists, setLists] = useState<Record<string, { id: number; value: string; label?: string }[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [editing, setEditing] = useState<FinanceLog | null>(null);
  const [kind, setKind] = useState<FinanceLog["kind"]>("expense");
  const [currency, setCurrency] = useState<FinanceLog["currency"]>("IRT");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [note, setNote] = useState("");
  const [whenLocal, setWhenLocal] = useState(""); // datetime-local; empty = auto now
  const [showPastTime, setShowPastTime] = useState(false);

  // Draft of the new-transaction form; frozen while editing so edit values
  // never overwrite a half-filled new entry.
  const snapshot = { kind, currency, amount, category, paymentMethod, note, whenLocal };
  const dirty = amount.trim() !== "" || note.trim() !== "" || whenLocal !== "" || paymentMethod.trim() !== "";
  const frozenRef = useRef<{ snapshot: typeof snapshot; dirty: boolean } | null>(null);
  if (!editing) frozenRef.current = { snapshot, dirty };

  const clearDraft = useFormDraft(
    "finance-entry",
    editing && frozenRef.current ? frozenRef.current.snapshot : snapshot,
    editing && frozenRef.current ? frozenRef.current.dirty : dirty,
    (d) => {
      if (typeof d.kind === "string") setKind(d.kind as FinanceLog["kind"]);
      if (typeof d.currency === "string") setCurrency(d.currency as FinanceLog["currency"]);
      if (typeof d.amount === "string") setAmount(d.amount);
      if (typeof d.category === "string") setCategory(d.category);
      if (typeof d.paymentMethod === "string") setPaymentMethod(d.paymentMethod);
      if (typeof d.note === "string") setNote(d.note);
      if (typeof d.whenLocal === "string") { setWhenLocal(d.whenLocal); if (d.whenLocal) setShowPastTime(true); }
    }
  );

  const load = useCallback(async () => {
    // allSettled: a lists failure must not blank transactions/totals.
    const [res, li] = await Promise.allSettled([
      api.get<{ ok: true; items: FinanceLog[]; totals: FinanceTotal[]; categories?: FinanceCategoryTotal[] }>(`/api/finance?range=${range}&limit=${PAGE}`),
      api.getCached<{ ok: true; lists: Record<string, { id: number; value: string; label?: string }[]> }>("/api/lists"),
    ]);
    if (res.status === "fulfilled") {
      setItems(Array.isArray(res.value.items) ? res.value.items : []);
      setTotals(Array.isArray(res.value.totals) ? res.value.totals : []);
      setCategories(Array.isArray(res.value.categories) ? res.value.categories : []);
      setHasMore((res.value.items?.length ?? 0) >= PAGE);
      setLoadErr("");
    } else {
      setLoadErr(res.reason instanceof Error ? res.reason.message : "خطا در بارگذاری مالی");
    }
    if (li.status === "fulfilled") setLists(li.value.lists ?? {});
    setLoading(false);
  }, [range]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  async function loadMore() {
    const last = items[items.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.get<{ ok: true; items: FinanceLog[] }>(
        `/api/finance?range=${range}&limit=${PAGE}&before_id=${last.id}`
      );
      const fresh = (r.items ?? []).filter((x) => !items.some((y) => y.id === x.id));
      setItems((prev) => [...prev, ...fresh]);
      setHasMore(fresh.length >= PAGE);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری بیشتر", true);
    } finally { setLoadingMore(false); }
  }

  function getTotal(cur: "IRT" | "USD" | "USDT", k: FinanceLog["kind"]): number {
    return totals.find((t) => t.currency === cur && t.kind === k)?.total ?? 0;
  }

  function resetForm() {
    setAmount(""); setNote(""); setPaymentMethod(""); setWhenLocal(""); setShowPastTime(false);
  }

  function startEdit(item: FinanceLog) {
    setEditing(item);
    setKind(item.kind); setCurrency(item.currency); setAmount(String(item.amount));
    setCategory(item.category); setPaymentMethod(item.payment_method || ""); setNote(item.note || "");
    setWhenLocal(datetimeLocalValue(item.timestamp)); setShowPastTime(true);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function cancelEdit() {
    setEditing(null);
    resetForm();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = requiredNumber(amount, "مبلغ", { min: 0, allowZero: false });
    if (!parsed.ok) { onToast(parsed.error, true); return; }
    const num = parsed.value!;
    if (!category.trim()) { onToast("دسته‌بندی را وارد کن؛ چیزی حدس زده نمی‌شود", true); return; }
    const whenIso = whenLocal ? fromDatetimeLocal(whenLocal) ?? undefined : undefined;
    if (whenLocal && !whenIso) { onToast("زمان تراکنش معتبر نیست", true); return; }
    if (whenIso && new Date(whenIso).getTime() > Date.now() + 5 * 60_000) {
      onToast("زمان تراکنش نمی‌تواند در آینده باشد", true);
      return;
    }
    const base = {
      kind,
      currency,
      amount: num,
      category: category.trim(),
      payment_method: paymentMethod.trim(),
      note: note.trim(),
    };
    setSaving(true);
    try {
      if (editing) {
        const timeChanged = whenIso &&
          Math.abs(new Date(whenIso).getTime() - new Date(editing.timestamp).getTime()) > 60_000;
        try {
          await api.patch(`/api/finance/${editing.id}`, {
            ...base, ...(timeChanged ? { timestamp: whenIso } : {}),
          });
        } catch (err) {
          if (!timeChanged) throw err;
          await api.patch(`/api/finance/${editing.id}`, base);
          onToast("ویرایش ذخیره شد، ولی سرور تغییر زمان را نپذیرفت", true);
        }
        haptic("success");
        setHighlightId(editing.id);
        setEditing(null);
        resetForm();
        onToast("تراکنش ویرایش شد");
      } else {
        const res = await api.post<{ ok: true; id?: number }>("/api/finance", {
          ...base, ...(whenIso ? { timestamp: whenIso } : {}),
        });
        haptic("success");
        clearDraft();
        setHighlightId(res.id ?? null);
        resetForm();
        onToast("تراکنش ثبت شد");
      }
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت تراکنش", true);
    } finally {
      setSaving(false);
    }
  }

  async function remove(item: FinanceLog) {
    const idx = items.findIndex((x) => x.id === item.id);
    setItems((prev) => prev.filter((x) => x.id !== item.id));
    try {
      await api.del(`/api/finance/${item.id}`);
      haptic("success");
      onToast("تراکنش حذف شد", false, async () => {
        try {
          await api.post(`/api/restore/finance/${item.id}`);
          onToast("تراکنش بازگردانده شد");
          await load();
        } catch (err) {
          onToast(err instanceof Error ? err.message : "بازگردانی ناموفق بود", true);
        }
      });
      void load();
    } catch (err) {
      setItems((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, item);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  const whenIsoPreview = whenLocal ? fromDatetimeLocal(whenLocal) ?? undefined : undefined;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h2 className="text-base font-extrabold">💰 مالی</h2>
      <SectionSettings title="مالی" onToast={onToast} onChanged={() => { void load(); }} groups={[{title:"دسته‌های خرج",source:"app",kind:"finance_expense"},{title:"دسته‌های درآمد",source:"app",kind:"finance_income"},{title:"دسته‌های پس‌انداز",source:"app",kind:"finance_saving"}]} defaults={[]}  /></div>
    <div className="space-y-4">
      {/* Range filter */}
      <div className="grid grid-cols-4 gap-1 card p-1" role="group" aria-label="بازه زمانی">
        {[
          { id: "today", label: "امروز" },
          { id: "week", label: "۷ روز" },
          { id: "month", label: "۳۰ روز" },
          { id: "all", label: "همه" },
        ].map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={range === r.id}
            onClick={() => setRange(r.id as typeof range)}
            className={`min-h-11 rounded-lg text-xs font-medium ${range === r.id ? "bg-indigo-600 text-white" : "text-zinc-400"}`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {loadErr && (
        <div className="glass p-3.5 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{loadErr}</span>
          <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0"
            onClick={() => { setLoading(true); load(); }}>تلاش دوباره</button>
        </div>
      )}

      {/* Multi-currency KPI cards */}
      {(["IRT", "USD", "USDT"] as const).map((cur) => {
        const inc = getTotal(cur, "income");
        const exp = getTotal(cur, "expense");
        const sav = getTotal(cur, "saving");
        if (cur !== "IRT" && inc === 0 && exp === 0 && sav === 0) return null;
        return (
          <div key={cur} className="space-y-1.5">
            <div className="text-[11px] font-semibold text-zinc-400">
              {cur === "IRT" ? "خلاصه تومانی (IRT)" : cur === "USD" ? "خلاصه دلاری (USD)" : "خلاصه تتری (USDT)"}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="card p-2.5 text-center">
                <div className="text-[11px] text-zinc-400">درآمد</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-emerald-400 mt-0.5">{formatMoney(inc, cur)}</div>
              </div>
              <div className="card p-2.5 text-center">
                <div className="text-[11px] text-zinc-400">هزینه</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-rose-400 mt-0.5">{formatMoney(exp, cur)}</div>
              </div>
              <div className="card p-2.5 text-center">
                <div className="text-[11px] text-zinc-400">پس‌انداز</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-sky-400 mt-0.5">{formatMoney(sav, cur)}</div>
              </div>
            </div>
          </div>
        );
      })}

      {/* Category summary, grouped per currency (never mixing IRT with USD cents) */}
      {(["IRT", "USD", "USDT"] as const).map((cur) => {
        const rows = categories.filter((c) => c.currency === cur && c.total !== 0)
          .sort((a, b) => Math.abs(b.total) - Math.abs(a.total)).slice(0, 8);
        if (rows.length === 0) return null;
        return (
          <div key={cur} className="card p-3.5 space-y-2">
            <SectionTitle>خلاصه دسته‌ها — {cur === "IRT" ? "تومان" : cur}</SectionTitle>
            {rows.map((c) => (
              <div key={`${c.kind}-${c.category}`} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 break-words">{c.category}
                  <span className="text-zinc-400"> • {KIND_LABEL[c.kind]}</span></span>
                <span dir="ltr" className={`shrink-0 font-bold tabular-nums ${c.kind === "income" ? "text-emerald-400" : c.kind === "expense" ? "text-rose-400" : "text-sky-400"}`}>
                  {formatMoney(c.total, cur)}
                </span>
              </div>
            ))}
          </div>
        );
      })}

      <FinanceMonthlyReport items={items} />
      <FinanceInsights items={items} onToast={onToast} onChanged={load} />
      <FinanceJournalPanel onToast={onToast} onChanged={load} />

      {/* Add / edit transaction form */}
      <form ref={formRef} onSubmit={submit} className="card p-4 space-y-3 scroll-mt-4">
        <SectionTitle
          action={editing ? (
            <button type="button" onClick={cancelEdit}
              className="min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold inline-flex items-center gap-1">
              <X className="w-4 h-4" /> انصراف از ویرایش
            </button>
          ) : undefined}
        >
          {editing ? `ویرایش تراکنش (${KIND_LABEL[editing.kind]} • ${dtLabel(editing.timestamp)})` : "ثبت تراکنش جدید"}
        </SectionTitle>

        <div className="glass-row rounded-2xl p-3 space-y-2">
          <div className="flex items-start gap-2 text-xs leading-6">
            <Clock className="w-4 h-4 mt-1 shrink-0 text-sky-300" />
            <span>
              {whenIsoPreview ? (
                <>زمان تراکنش: <b>{formatDateFull(whenIsoPreview)}</b> • ساعت <b className="tabular-nums">{formatTime(whenIsoPreview)}</b> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
              ) : (
                <>ثبت خودکار: <LiveClock intervalMs={30_000}>{(now) => (
                  <><b>{formatDateFull(now.toISOString())}</b> • ساعت <b className="tabular-nums">{formatTime(now.toISOString())}</b></>
                )}</LiveClock> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
              )}
            </span>
          </div>
          <button type="button" onClick={() => setShowPastTime(!showPastTime)} aria-expanded={showPastTime}
            className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-medium text-zinc-300 inline-flex items-center gap-1">
            {editing ? "تغییر زمان تراکنش" : "ثبت با زمان گذشته (اختیاری)"}
            <ChevronDown className={`w-4 h-4 transition-transform ${showPastTime ? "rotate-180" : ""}`} />
          </button>
          {showPastTime && (
            <div className="flex items-end gap-2">
              <div className="flex-1 text-[11px] text-zinc-400">تاریخ شمسی و ساعت تراکنش
                <JalaliDateInput withTime ariaLabel="تاریخ شمسی تراکنش" value={whenLocal || datetimeLocalValue()} onChange={setWhenLocal} />
              </div>
              {whenLocal && !editing && (
                <button type="button" onClick={() => setWhenLocal("")}
                  className="min-h-11 px-3 rounded-xl bg-zinc-800 text-xs text-zinc-300">الان</button>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="نوع تراکنش">
          {(Object.entries(KIND_LABEL) as [FinanceLog["kind"], string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={kind === id}
              onClick={() => setKind(id)}
              className={`min-h-11 rounded-xl text-xs font-medium border ${
                kind === id ? "bg-indigo-600/25 border-indigo-500 text-indigo-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="ارز">
          {(["IRT", "USD", "USDT"] as const).map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={currency === c}
              onClick={() => setCurrency(c)}
              className={`min-h-11 rounded-xl text-xs font-semibold border ${
                currency === c ? "bg-emerald-600/20 border-emerald-500 text-emerald-300" : "bg-zinc-950 border-zinc-800 text-zinc-400"
              }`}
            >
              {c === "IRT" ? "تومان" : c}
            </button>
          ))}
        </div>

        <label className="block text-[11px] text-zinc-400">
          مبلغ ({currency === "IRT" ? "تومان" : currency})
          <input
            dir="ltr"
            inputMode="decimal"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(normalizeNumericText(e.target.value))}
            className="input-base mt-1 min-h-11 tabular-nums"
          />
        </label>

        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">دسته‌بندی {KIND_LABEL[kind]}</div>
          <SuggestionInput ariaLabel="دسته‌بندی" placeholder="دسته را تایپ کن یا از پیشنهادها انتخاب کن؛ از ⚙ تنظیمات ویرایش می‌شود"
            value={category} onChange={setCategory}
            suggestions={(lists[`finance_${kind}`] ?? []).map((c) => ({ value: c.value, label: c.label }))} />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-zinc-400">روش پرداخت
            <input placeholder="اختیاری" value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)} className="input-base mt-1 min-h-11" />
          </label>
          <label className="text-[11px] text-zinc-400">یادداشت
            <input placeholder="اختیاری" value={note}
              onChange={(e) => setNote(e.target.value)} className="input-base mt-1 min-h-11" />
          </label>
        </div>

        {!editing && <DraftIndicator dirty={clearDraft.dirty} restored={clearDraft.restored} />}
        <SubmitButton type="submit" variant="success" loading={saving}>
          {editing ? `ذخیره ویرایش ${KIND_LABEL[kind]}` : `ثبت ${KIND_LABEL[kind]}`}
        </SubmitButton>
      </form>

      {/* History */}
      <div className="space-y-2">
        <SectionTitle>تراکنش‌ها ({items.length})</SectionTitle>
        {loading ? (
          <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="skeleton h-16 rounded-3xl" />)}</div>
        ) : items.length === 0 ? (
          <div className="card p-6 text-center text-xs text-zinc-400">
            در این بازه تراکنشی نیست؛ اولین را از فرم بالا ثبت کن.
          </div>
        ) : (
          <>
            {items.map((item) => (
              <div key={item.id}
                className={`card p-3 space-y-2 text-xs ${highlightId === item.id ? "ring-2 ring-emerald-500/60" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-zinc-200 flex items-center gap-2 flex-wrap">
                      <span className="break-words">{item.category}</span>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">{KIND_LABEL[item.kind]}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
                      {dtLabel(item.timestamp)}
                      {item.payment_method ? ` • ${item.payment_method}` : ""}
                    </div>
                    {item.note && <div className="text-[11px] text-zinc-400 mt-0.5 break-words">{item.note}</div>}
                  </div>
                  <span
                    dir="ltr"
                    className={`shrink-0 font-bold tabular-nums ${
                      item.kind === "income" ? "text-emerald-400"
                        : item.kind === "expense" ? "text-rose-400" : "text-sky-400"
                    }`}
                  >
                    {item.kind === "expense" ? "-" : "+"}
                    {formatMoney(item.amount, item.currency)}
                  </span>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => startEdit(item)} aria-label={`ویرایش تراکنش ${item.category}`}
                    className="flex-1 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                    <Pencil className="w-4 h-4" /> ویرایش
                  </button>
                  <button type="button" onClick={() => remove(item)} aria-label={`حذف تراکنش ${item.category}`}
                    className="flex-1 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                    <Trash2 className="w-4 h-4" /> حذف
                  </button>
                </div>
              </div>
            ))}
            {hasMore && (
              <button type="button" onClick={loadMore} disabled={loadingMore}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200 disabled:opacity-50">
                {loadingMore ? "در حال بارگذاری..." : "نمایش تراکنش‌های قدیمی‌تر"}
              </button>
            )}
          </>
        )}
      </div>
    </div></div>
  );
}
