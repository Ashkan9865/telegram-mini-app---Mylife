import React, { useMemo, useState } from "react";
import { formatNum } from "../lib/format";

/**
 * Built-in Position Size Calculator ported from Trade City Pro v1.51 Calculator sheet
 */
export function PositionCalculator({ defaultBalance = 6000, defaultFeePct = 0.05 }: { defaultBalance?: number; defaultFeePct?: number }) {
  const [balance, setBalance] = useState(String(defaultBalance));
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [entry, setEntry] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [riskPct, setRiskPct] = useState("1");
  const [rr, setRr] = useState("2");
  const [leverage, setLeverage] = useState("10");
  const [feePct, setFeePct] = useState(String(defaultFeePct));

  const result = useMemo(() => {
    const bal = Number(balance);
    const e = Number(entry);
    const sl = Number(stopLoss);
    const rPct = Number(riskPct);
    const rewardRatio = Number(rr);
    const lev = Math.max(Number(leverage) || 1, 1);
    const fee = Math.max(Number(feePct) || 0, 0) / 100;

    if (!bal || !e || !sl || e === sl || !rPct) return null;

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
      tpPrice,
      estProfitNet: grossProfit - feesEntryTp,
      feesEntryTp,
      estLossNet: grossLoss + feesEntrySl,
      feesEntrySl,
    };
  }, [balance, side, entry, stopLoss, riskPct, rr, leverage, feePct]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {(["LONG", "SHORT"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setSide(s)}
            className={`py-2 rounded-xl text-xs font-bold border ${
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
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>موجودی (USDT)</span>
          <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={balance} onChange={(e) => setBalance(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>ریسک (%)</span>
          <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>Entry Price</span>
          <input dir="ltr" inputMode="decimal" placeholder="مثلاً 95000" className="input-base tabular-nums" value={entry} onChange={(e) => setEntry(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>Stop Loss</span>
          <input dir="ltr" inputMode="decimal" placeholder="مثلاً 94200" className="input-base tabular-nums" value={stopLoss} onChange={(e) => setStopLoss(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>Risk:Reward</span>
          <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={rr} onChange={(e) => setRr(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1">
          <span>اهرم (Leverage)</span>
          <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
        </label>
        <label className="text-[11px] text-zinc-400 space-y-1 col-span-2">
          <span>کارمزد میانگین یک‌طرفه (%)</span>
          <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={feePct} onChange={(e) => setFeePct(e.target.value)} />
        </label>
      </div>

      {result ? (
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-3 grid grid-cols-2 gap-2.5 text-xs">
          <div><div className="text-zinc-500">حجم (Qty)</div><div dir="ltr" className="font-bold tabular-nums">{formatNum(result.qty, 5)}</div></div>
          <div><div className="text-zinc-500">مارجین لازم</div><div dir="ltr" className="font-bold tabular-nums text-indigo-300">{formatNum(result.marginUsd, 2)} USDT</div></div>
          <div><div className="text-zinc-500">ارزش سفارش</div><div dir="ltr" className="font-semibold tabular-nums">{formatNum(result.orderValue, 2)} USDT</div></div>
          <div><div className="text-zinc-500">فاصله SL</div><div dir="ltr" className="font-semibold tabular-nums">{formatNum(result.slToEntryPct, 2)}%</div></div>
          <div><div className="text-zinc-500">TP در R:R</div><div dir="ltr" className="font-semibold tabular-nums text-sky-300">{formatNum(result.tpPrice, 4)}</div></div>
          <div><div className="text-zinc-500">سود خالص (-Fee)</div><div dir="ltr" className="font-bold tabular-nums text-emerald-400">+{formatNum(result.estProfitNet, 2)} USDT</div></div>
          <div><div className="text-zinc-500">ضرر کل (+Fee)</div><div dir="ltr" className="font-bold tabular-nums text-rose-400">-{formatNum(result.estLossNet, 2)} USDT</div></div>
          <div><div className="text-zinc-500">Fee (E+TP / E+SL)</div><div dir="ltr" className="text-[11px] tabular-nums">{formatNum(result.feesEntryTp, 2)} / {formatNum(result.feesEntrySl, 2)}</div></div>
        </div>
      ) : (
        <p className="text-xs text-zinc-500 text-center py-2">برای محاسبه، قیمت ورود و استاپ را وارد کنید.</p>
      )}
    </div>
  );
}
