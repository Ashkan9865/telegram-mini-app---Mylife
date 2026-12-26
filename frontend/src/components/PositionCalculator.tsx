import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { formatNum } from "../lib/format";
import { useFormDraft } from "../lib/draft";
import { normalizeNumericText, numberOrNull } from "../lib/numbers";

export interface PositionCalcResult {
  side: "LONG" | "SHORT";
  entry: number;
  stopLoss: number;
  takeProfit: number;
  marginUsdt: number;
  leverage: number;
  qty: number;
  riskUsdt: number;
}

/**
 * Built-in Position Size Calculator ported from Trade City Pro v1.51 Calculator sheet.
 * Inputs survive tab switches (draft), account defaults sync in until the
 * user edits them, and the result can be pushed into the new-position form.
 */
export function PositionCalculator({
  defaultBalance,
  defaultFeePct,
  defaultRiskPct,
  defaultLeverage,
  defaultRr,
  onApply,
}: {
  defaultBalance?: number;
  defaultFeePct?: number;
  defaultRiskPct?: number;
  /** From ui_defaults.default_leverage / default_rr (SectionSettings). */
  defaultLeverage?: number;
  defaultRr?: number;
  onApply?: (result: PositionCalcResult) => void;
}) {
  const [balance, setBalance] = useState(defaultBalance != null ? String(defaultBalance) : "");
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [entry, setEntry] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [riskPct, setRiskPct] = useState(defaultRiskPct != null ? String(defaultRiskPct) : "");
  const [rr, setRr] = useState(defaultRr != null ? String(defaultRr) : "");
  const [leverage, setLeverage] = useState(defaultLeverage != null ? String(defaultLeverage) : "");
  const [feePct, setFeePct] = useState(defaultFeePct != null ? String(defaultFeePct) : "");
  const touchedRef = useRef<Set<string>>(new Set());
  const touch = (key: string) => { touchedRef.current.add(key); };

  // Account defaults arrive async (stats load): adopt them for fields the
  // user has not edited yet, never overwrite typed values.
  useEffect(() => {
    if (!touchedRef.current.has("balance") && defaultBalance != null) setBalance(String(defaultBalance));
  }, [defaultBalance]);
  useEffect(() => {
    if (!touchedRef.current.has("riskPct") && defaultRiskPct != null) setRiskPct(String(defaultRiskPct));
  }, [defaultRiskPct]);
  useEffect(() => {
    if (!touchedRef.current.has("feePct") && defaultFeePct != null) setFeePct(String(defaultFeePct));
  }, [defaultFeePct]);
  useEffect(() => {
    if (!touchedRef.current.has("leverage") && defaultLeverage != null) setLeverage(String(defaultLeverage));
  }, [defaultLeverage]);
  useEffect(() => {
    if (!touchedRef.current.has("rr") && defaultRr != null) setRr(String(defaultRr));
  }, [defaultRr]);

  useFormDraft(
    "position-calculator",
    { balance, side, entry, stopLoss, riskPct, rr, leverage, feePct },
    entry.trim() !== "" || stopLoss.trim() !== "",
    (draft) => {
      const d = draft as Record<string, unknown>;
      const str = (k: string, set: (v: string) => void) => {
        if (typeof d[k] === "string" && d[k]) { set(d[k] as string); touch(k); }
      };
      str("balance", setBalance); str("entry", setEntry); str("stopLoss", setStopLoss);
      str("riskPct", setRiskPct); str("rr", setRr); str("leverage", setLeverage); str("feePct", setFeePct);
      if (d.side === "LONG" || d.side === "SHORT") setSide(d.side);
    }
  );

  const result = useMemo(() => {
    const bal = numberOrNull(balance);
    const e = numberOrNull(entry);
    const sl = numberOrNull(stopLoss);
    const rPct = numberOrNull(riskPct);
    const rewardRatio = numberOrNull(rr);
    const lev = numberOrNull(leverage);
    const feeRaw = numberOrNull(feePct);
    if (!bal || !e || !sl || e === sl || !rPct || !rewardRatio || !lev || lev < 1 || feeRaw === null || feeRaw < 0) return null;
    const fee = feeRaw / 100;

    const riskUsd = bal * (rPct / 100);
    const slDist = Math.abs(e - sl);
    const slToEntryPct = (slDist / e) * 100;
    const qty = riskUsd / (slDist + e * fee * 2);
    const orderValue = qty * e;
    const marginUsd = orderValue / lev;
    const tpPrice = side === "LONG" ? e + slDist * rewardRatio : e - slDist * rewardRatio;
    const feesEntryTp = orderValue * fee + qty * tpPrice * fee;
    const feesEntrySl = orderValue * fee + qty * sl * fee;
    const grossProfit = qty * slDist * rewardRatio;
    const grossLoss = qty * slDist;

    return {
      riskUsd,
      slToEntryPct,
      qty,
      orderValue,
      marginUsd,
      marginPctOfBalance: bal > 0 ? (marginUsd / bal) * 100 : 0,
      tpPrice,
      estProfitNet: grossProfit - feesEntryTp,
      feesEntryTp,
      estLossNet: grossLoss + feesEntrySl,
      feesEntrySl,
    };
  }, [balance, side, entry, stopLoss, riskPct, rr, leverage, feePct]);

  const warnings = useMemo(() => {
    const out: string[] = [];
    const e = numberOrNull(entry);
    const sl = numberOrNull(stopLoss);
    if (e && sl) {
      if (side === "LONG" && sl >= e) out.push("در LONG حد ضرر باید پایین‌تر از قیمت ورود باشد.");
      if (side === "SHORT" && sl <= e) out.push("در SHORT حد ضرر باید بالاتر از قیمت ورود باشد.");
    }
    if (result && numberOrNull(balance) !== null && result.marginUsd > numberOrNull(balance)!)
      out.push("مارجین لازم از موجودی بیشتر است؛ ریسک یا اهرم را بازبینی کن.");
    if ((numberOrNull(riskPct) ?? 0) > 5) out.push("ریسک بالای ۵٪ حساب در یک پوزیشن است.");
    return out;
  }, [entry, stopLoss, side, result, balance, riskPct]);

  const field = (
    label: string,
    key: string,
    value: string,
    set: (v: string) => void,
    placeholder?: string,
    colSpan = false
  ) => (
    <label className={`text-[11px] text-zinc-400 space-y-1 ${colSpan ? "col-span-2" : ""}`}>
      <span>{label}</span>
      <input
        dir="ltr"
        inputMode="decimal"
        placeholder={placeholder}
        className="input-base min-h-11 tabular-nums"
        value={value}
        onChange={(e) => { touch(key); set(normalizeNumericText(e.target.value)); }}
      />
    </label>
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="جهت پوزیشن">
        {(["LONG", "SHORT"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={side === s}
            onClick={() => setSide(s)}
            className={`min-h-11 rounded-xl text-xs font-bold border ${
              side === s
                ? s === "LONG"
                  ? "bg-emerald-600/20 border-emerald-500 text-emerald-300"
                  : "bg-rose-600/20 border-rose-500 text-rose-300"
                : "bg-zinc-950 border-zinc-800 text-zinc-400"
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        {field("موجودی (USDT)", "balance", balance, setBalance)}
        {field("ریسک (%)", "riskPct", riskPct, setRiskPct)}
        {field("قیمت ورود (Entry Price)", "entry", entry, setEntry, "مثلاً 95000")}
        {field("حد ضرر (Stop Loss)", "stopLoss", stopLoss, setStopLoss, "مثلاً 94200")}
        {field("Risk:Reward", "rr", rr, setRr)}
        {field("اهرم (Leverage)", "leverage", leverage, setLeverage)}
        {field("کارمزد میانگین یک‌طرفه (%)", "feePct", feePct, setFeePct, undefined, true)}
      </div>

      {warnings.length > 0 && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-1">
          {warnings.map((w) => (
            <p key={w} className="text-xs text-amber-200 flex items-start gap-1.5 leading-6">
              <AlertTriangle className="w-4 h-4 mt-1 shrink-0" /> {w}
            </p>
          ))}
        </div>
      )}

      {result ? (
        <>
          <div className="glass-row rounded-2xl p-3.5 grid grid-cols-2 gap-2.5 text-xs">
            <div><div className="text-zinc-400">حجم (Qty)</div><div dir="ltr" className="font-bold tabular-nums">{formatNum(result.qty, 5)}</div></div>
            <div><div className="text-zinc-400">مارجین لازم</div><div dir="ltr" className="font-bold tabular-nums text-indigo-300">{formatNum(result.marginUsd, 2)} USDT</div></div>
            <div><div className="text-zinc-400">ارزش سفارش</div><div dir="ltr" className="font-semibold tabular-nums">{formatNum(result.orderValue, 2)} USDT</div></div>
            <div><div className="text-zinc-400">مارجین از حساب</div><div dir="ltr" className="font-semibold tabular-nums">{formatNum(result.marginPctOfBalance, 1)}%</div></div>
            <div><div className="text-zinc-400">ریسک دلاری</div><div dir="ltr" className="font-semibold tabular-nums text-rose-300">{formatNum(result.riskUsd, 2)} USDT</div></div>
            <div><div className="text-zinc-400">فاصله SL</div><div dir="ltr" className="font-semibold tabular-nums">{formatNum(result.slToEntryPct, 2)}%</div></div>
            <div><div className="text-zinc-400">TP در R:R</div><div dir="ltr" className="font-semibold tabular-nums text-sky-300">{formatNum(result.tpPrice, 4)}</div></div>
            <div><div className="text-zinc-400">سود خالص (-Fee)</div><div dir="ltr" className="font-bold tabular-nums text-emerald-400">+{formatNum(result.estProfitNet, 2)} USDT</div></div>
            <div><div className="text-zinc-400">ضرر کل (+Fee)</div><div dir="ltr" className="font-bold tabular-nums text-rose-400">-{formatNum(result.estLossNet, 2)} USDT</div></div>
            <div><div className="text-zinc-400">Fee (E+TP / E+SL)</div><div dir="ltr" className="text-[11px] tabular-nums">{formatNum(result.feesEntryTp, 2)} / {formatNum(result.feesEntrySl, 2)}</div></div>
          </div>
          {onApply && (
            <button
              type="button"
              onClick={() => onApply({
                side,
                entry: numberOrNull(entry)!,
                stopLoss: numberOrNull(stopLoss)!,
                takeProfit: result.tpPrice,
                marginUsdt: result.marginUsd,
                leverage: numberOrNull(leverage)!,
                qty: result.qty,
                riskUsdt: result.riskUsd,
              })}
              className="w-full min-h-11 rounded-xl bg-emerald-600 text-white text-sm font-bold inline-flex items-center justify-center gap-1.5"
            >
              انتقال به فرم پوزیشن جدید <ArrowLeft className="w-4 h-4" />
            </button>
          )}
        </>
      ) : (
        <p className="text-xs text-zinc-400 text-center py-2">برای محاسبه، موجودی، ریسک، ورود، استاپ، R:R، اهرم و کارمزد را وارد کن؛ هیچ‌کدام پیش‌فرض حدسی ندارند (ارقام فارسی قبول است).</p>
      )}
    </div>
  );
}
