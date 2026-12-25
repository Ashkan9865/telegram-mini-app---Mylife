import React, { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { formatMoney } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { FinanceLog } from "../types";
import { SectionTitle, SubmitButton } from "../components/ui";

const PRESET_CATEGORIES = ["غذا", "کافه", "رفت‌وآمد", "مکمل", "باشگاه", "درآمد ترید", "حقوق", "پس‌انداز", "ابزار/اشتراک", "سایر"];

interface FinanceTotal {
  currency: "IRT" | "USD" | "USDT";
  kind: "expense" | "income" | "saving";
  total: number;
}

export function FinanceTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [range, setRange] = useState<"today" | "week" | "month" | "all">("month");
  const [items, setItems] = useState<FinanceLog[]>([]);
  const [totals, setTotals] = useState<FinanceTotal[]>([]);
  const [saving, setSaving] = useState(false);

  const [kind, setKind] = useState<FinanceLog["kind"]>("expense");
  const [currency, setCurrency] = useState<FinanceLog["currency"]>("IRT");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("غذا");
  const [note, setNote] = useState("");

  const clearDraft = useFormDraft(
    "finance-entry",
    { kind, currency, amount, category, note },
    amount.trim() !== "" || note.trim() !== "",
    (d) => {
      if (typeof d.kind === "string") setKind(d.kind as FinanceLog["kind"]);
      if (typeof d.currency === "string") setCurrency(d.currency as FinanceLog["currency"]);
      if (typeof d.amount === "string") setAmount(d.amount);
      if (typeof d.category === "string") setCategory(d.category);
      if (typeof d.note === "string") setNote(d.note);
    }
  );

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ ok: true; items: FinanceLog[]; totals: FinanceTotal[] }>(
        `/api/finance?range=${range}&limit=50`
      );
      setItems(res.items);
      setTotals(res.totals);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری مالی", true);
    }
  }, [range, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  function getTotal(cur: "IRT" | "USD" | "USDT", k: FinanceLog["kind"]): number {
    return totals.find((t) => t.currency === cur && t.kind === k)?.total ?? 0;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      onToast("مبلغ معتبر وارد کنید", true);
      return;
    }
    setSaving(true);
    try {
      await api.post("/api/finance", {
        kind,
        currency,
        amount: num,
        category: category.trim() || "سایر",
        note: note.trim(),
      });
      haptic("success");
      clearDraft();
      setAmount("");
      setNote("");
      onToast("تراکنش ثبت شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت تراکنش", true);
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: number) {
    try {
      await api.del(`/api/finance/${id}`);
      setItems((prev) => prev.filter((x) => x.id !== id));
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  return (
    <div className="space-y-4">
      {/* Range filter */}
      <div className="grid grid-cols-4 gap-1 card p-1">
        {[
          { id: "today", label: "امروز" },
          { id: "week", label: "۷ روز" },
          { id: "month", label: "۳۰ روز" },
          { id: "all", label: "همه" },
        ].map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setRange(r.id as typeof range)}
            className={`py-1.5 rounded-lg text-xs font-medium ${range === r.id ? "bg-indigo-600 text-white" : "text-zinc-400"}`}
          >
            {r.label}
          </button>
        ))}
      </div>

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
                <div className="text-[10px] text-zinc-400">درآمد</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-emerald-400 mt-0.5">{formatMoney(inc, cur)}</div>
              </div>
              <div className="card p-2.5 text-center">
                <div className="text-[10px] text-zinc-400">هزینه</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-rose-400 mt-0.5">{formatMoney(exp, cur)}</div>
              </div>
              <div className="card p-2.5 text-center">
                <div className="text-[10px] text-zinc-400">پس‌انداز</div>
                <div dir="ltr" className="text-xs font-bold tabular-nums text-sky-400 mt-0.5">{formatMoney(sav, cur)}</div>
              </div>
            </div>
          </div>
        );
      })}

      {/* Add transaction form */}
      <form onSubmit={submit} className="card p-4 space-y-3">
        <SectionTitle>ثبت تراکنش جدید</SectionTitle>
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { id: "expense", label: "خرج" },
            { id: "income", label: "درآمد" },
            { id: "saving", label: "پس‌انداز" },
          ].map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => setKind(k.id as FinanceLog["kind"])}
              className={`py-2 rounded-xl text-xs font-medium border ${
                kind === k.id ? "bg-indigo-600/25 border-indigo-500 text-indigo-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(["IRT", "USD", "USDT"] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCurrency(c)}
              className={`py-1.5 rounded-xl text-xs font-semibold border ${
                currency === c ? "bg-emerald-600/20 border-emerald-500 text-emerald-300" : "bg-zinc-950 border-zinc-800 text-zinc-400"
              }`}
            >
              {c === "IRT" ? "تومان" : c}
            </button>
          ))}
        </div>

        <input
          dir="ltr"
          inputMode="decimal"
          placeholder={currency === "IRT" ? "مبلغ (تومان)" : `مبلغ (${currency})`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="input-base tabular-nums"
        />

        <input
          list="finance-cats"
          placeholder="دسته‌بندی (مثلاً غذا، مکمل، کافه)"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="input-base"
        />
        <datalist id="finance-cats">
          {PRESET_CATEGORIES.map((c) => <option key={c} value={c} />)}
        </datalist>

        <input
          placeholder="یادداشت (اختیاری)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="input-base"
        />

        <SubmitButton type="submit" variant="success" loading={saving}>
          ثبت تراکنش
        </SubmitButton>
      </form>

      {/* Recent history */}
      <div className="space-y-2">
        <SectionTitle>تراکنش‌های اخیر ({items.length})</SectionTitle>
        {items.map((item) => (
          <div key={item.id} className="card p-3 flex items-center justify-between text-xs">
            <div>
              <div className="font-semibold text-zinc-200 flex items-center gap-2">
                <span>{item.category}</span>
                <span className="text-[10px] text-zinc-500">{item.local_date}</span>
              </div>
              {item.note && <div className="text-[11px] text-zinc-500 mt-0.5">{item.note}</div>}
            </div>
            <div className="flex items-center gap-2">
              <span
                dir="ltr"
                className={`font-bold tabular-nums ${
                  item.kind === "income"
                    ? "text-emerald-400"
                    : item.kind === "expense"
                      ? "text-rose-400"
                      : "text-sky-400"
                }`}
              >
                {item.kind === "expense" ? "-" : "+"}
                {formatMoney(item.amount, item.currency)}
              </span>
              <button type="button" onClick={() => remove(item.id)} className="p-1 text-zinc-500 hover:text-rose-400">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
