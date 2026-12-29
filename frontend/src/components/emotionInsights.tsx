import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import {
  JALALI_MONTHS, formatDateShort, formatNum, jalaliParts, toLocalDateString,
} from "../lib/format";
import { BarChart, Sparkline } from "./charts";
import { Field, JalaliDateInput, SectionTitle } from "./ui";
import type { Toast } from "./healthPanels";

/**
 * Emotion insights dashboard (V1.1.9): summary in سلامت, fuller view in
 * گزارش‌ها. Neutral metrics only — emotion names, frequency, intensity,
 * variability, time-of-day, recovery time and cross-journal associations
 * with n and range. Below 5 pairs a pattern says "داده کافی نیست".
 * Association is never causation; no diagnosis; free text never appears.
 */

interface MetricAvg { avg: number | null; n: number }

const fa = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined ? "—" : formatNum(v, digits);

function FrequencyBars({
  title,
  rows,
  showIntensity,
}: {
  title: string;
  rows: any[];
  showIntensity?: boolean;
}) {
  if (!rows?.length) return null;
  const max = Math.max(...rows.map((r) => r.count), 1);
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-semibold text-zinc-400">{title}</div>
      {rows.slice(0, 10).map((r) => (
        <div key={r.name} className="space-y-0.5">
          <div className="flex justify-between gap-2 text-xs">
            <span className="font-medium">{r.name}</span>
            <span className="tabular-nums text-zinc-300">
              {r.count} بار ({fa(r.pct_of_entries)}٪ ثبت‌ها)
              {showIntensity && (
                <> • شدت میانگین {r.intensity?.avg === null || r.intensity?.avg === undefined
                  ? "ثبت نشده"
                  : `${fa(r.intensity.avg)} از ۱۰ (n=${r.intensity.n})`}</>
              )}
            </span>
          </div>
          <div className="h-2 rounded-full bg-zinc-800 overflow-hidden" dir="ltr">
            <div
              className="h-full rounded-full bg-indigo-500/80"
              style={{ width: `${Math.max(4, (r.count / max) * 100)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmotionInsightsPanel({
  onToast,
  full = false,
  refreshKey = 0,
}: {
  onToast: Toast;
  full?: boolean;
  refreshKey?: number;
}) {
  const [days, setDays] = useState(30);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState<{ from: string; to: string } | null>(null);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  const query = applied
    ? `/api/emotion-journal/insights?from=${applied.from}&to=${applied.to}`
    : `/api/emotion-journal/insights?days=${days}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<any>(query);
      setData(r);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "تحلیل احساس در دسترس نیست");
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { void load(); }, [load, refreshKey]);
  void onToast;

  const dailyMoodPoints = useMemo(
    () => (data?.trends?.daily ?? []).map((d: any) => ({
      label: `${jalaliParts(d.date).d}/${jalaliParts(d.date).m}`,
      value: d.mood?.avg ?? null,
    })),
    [data]
  );
  const dailyEntryPoints = useMemo(
    () => (data?.trends?.daily ?? []).map((d: any) => ({
      label: `${jalaliParts(d.date).d}/${jalaliParts(d.date).m}`,
      value: d.entries ?? 0,
    })),
    [data]
  );

  const s = data?.summary;
  const cell = (label: string, value: string, hint?: string) => (
    <div className="glass-row rounded-2xl p-2.5 text-center">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div className="text-sm font-bold tabular-nums mt-0.5">{value}</div>
      {hint && <div className="text-[10px] text-zinc-500 tabular-nums">{hint}</div>}
    </div>
  );

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <SectionTitle>{full ? "تحلیل ژورنال احساسی" : "خلاصه احساس‌ها"}</SectionTitle>
        <div className="flex gap-1.5" role="group" aria-label="بازه تحلیل احساس">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" aria-pressed={!applied && days === d}
              onClick={() => { setDays(d); setApplied(null); setCustom(false); }}
              className={`min-h-11 px-3 rounded-xl text-xs font-semibold border ${!applied && days === d ? "bg-indigo-600/25 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>
              {d} روز
            </button>
          ))}
          {full && (
            <button type="button" aria-pressed={custom} onClick={() => setCustom(!custom)}
              className={`min-h-11 px-3 rounded-xl text-xs font-semibold border ${custom ? "bg-indigo-600/25 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>
              بازه دلخواه
            </button>
          )}
        </div>
      </div>

      {full && custom && (
        <div className="space-y-2">
          <Field label="از تاریخ (شمسی)">
            <JalaliDateInput ariaLabel="از تاریخ تحلیل احساس" value={from} onChange={setFrom} />
          </Field>
          <Field label="تا تاریخ (شمسی)">
            <JalaliDateInput ariaLabel="تا تاریخ تحلیل احساس" value={to || toLocalDateString()} onChange={setTo} />
          </Field>
          <button type="button" disabled={!from}
            onClick={() => setApplied({ from, to: to || toLocalDateString() })}
            className="w-full min-h-11 rounded-xl bg-indigo-600 text-white text-sm font-bold disabled:opacity-50">
            اعمال بازه
          </button>
        </div>
      )}

      {loading && !data ? (
        <p className="text-xs text-zinc-400">در حال بارگذاری تحلیل احساس…</p>
      ) : err && !data ? (
        <p className="text-xs text-amber-200 leading-6">
          تحلیل احساس در دسترس نیست ({err}). اگر تازه به‌روزرسانی کرده‌ای، اول مهاجرت ۰۰۱۳ و دیپلوی بک‌اند لازم است.
        </p>
      ) : data && s ? (
        <>
          <p className="text-[11px] text-zinc-400 tabular-nums">
            بازه: {formatDateShort(data.range.from)} تا {formatDateShort(data.range.to)}
          </p>
          <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2">
            {cell("ثبت‌ها", String(s.entries), `${s.days_with_entries} روز از ${s.days_in_range} روز`)}
            {cell("میانگین حال کلی", s.mood.avg === null ? "—" : `${fa(s.mood.avg, 2)} از ۵`, `n=${s.mood.n}`)}
            {cell("میانگین شدت احساس‌ها", s.intensity.avg === null ? "—" : `${fa(s.intensity.avg)} از ۱۰`, `n=${s.intensity.n}`)}
            {cell(
              "نوسان حال روزانه",
              s.variability.enough ? fa(s.variability.daily_mood_stddev, 2) : "داده کافی نیست",
              s.variability.enough
                ? `تغییر روزانه میانگین ${fa(s.variability.mean_abs_daily_change, 2)} • ${s.variability.n_days} روز`
                : `${s.variability.n_days} روز دارای حال کلی`
            )}
          </div>
          {!data.enough_data && (
            <p className="text-xs text-amber-200 leading-6">
              داده کافی نیست: در این بازه {s.entries} ثبت داری؛ الگوها از ۵ جفت داده به بعد عدد می‌دهند.
            </p>
          )}

          <div>
            <div className="text-[11px] font-semibold text-zinc-400 mb-1">روند حال کلی روزانه (۱ تا ۵)</div>
            <Sparkline points={dailyMoodPoints} color="#818CF8" format={(v) => fa(v, 2)} />
          </div>
          {full && (
            <div>
              <div className="text-[11px] font-semibold text-zinc-400 mb-1">تعداد ثبت در هر روز</div>
              <BarChart points={dailyEntryPoints} color="#818CF8" format={(v) => String(v)} />
            </div>
          )}

          <FrequencyBars title="فراوانی و شدت هر احساس" rows={data.emotions ?? []} showIntensity />
          <FrequencyBars title="فراوانی محرک‌ها" rows={data.triggers ?? []} />
          {full && <FrequencyBars title="فراوانی رفتارها" rows={data.behaviors ?? []} />}
          {full && <FrequencyBars title="فراوانی نیازها" rows={data.needs ?? []} />}

          <div className="space-y-1.5 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">الگوی ساعت روز</div>
            {(data.time_of_day ?? []).map((b: any) => (
              <div key={b.key} className="flex justify-between gap-2 text-xs">
                <span>{b.label_fa}</span>
                <span className="tabular-nums text-zinc-300">
                  {b.entries} ثبت • حال کلی {b.mood.avg === null ? "—" : fa(b.mood.avg, 2)}
                  {b.top_emotions?.length ? ` • ${b.top_emotions.map((t: any) => t.name).join("، ")}` : ""}
                </span>
              </div>
            ))}
          </div>

          {full && (
            <>
              <div className="space-y-1.5 border-t border-zinc-800 pt-3">
                <div className="text-[11px] font-semibold text-zinc-400">روز هفته</div>
                {(data.weekday ?? []).map((b: any) => (
                  <div key={b.key} className="flex justify-between gap-2 text-xs">
                    <span>{b.label_fa}</span>
                    <span className="tabular-nums text-zinc-300">
                      {b.entries} ثبت • حال کلی {b.mood.avg === null ? "—" : fa(b.mood.avg, 2)} (n={b.mood.n})
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5 border-t border-zinc-800 pt-3">
                <div className="text-[11px] font-semibold text-zinc-400">روند هفتگی و ماهانه شمسی</div>
                {(data.trends?.weekly ?? []).map((w: any) => (
                  <div key={w.key} className="flex justify-between gap-2 text-xs">
                    <span>هفته از {formatDateShort(w.week_start)}</span>
                    <span className="tabular-nums text-zinc-300">
                      {w.entries} ثبت • حال کلی {w.mood.avg === null ? "—" : fa(w.mood.avg, 2)}
                      {w.top_emotions?.length ? ` • ${w.top_emotions.map((t: any) => t.name).join("، ")}` : ""}
                    </span>
                  </div>
                ))}
                {(data.trends?.monthly ?? []).map((m: any) => (
                  <div key={m.key} className="flex justify-between gap-2 text-xs">
                    <span>{JALALI_MONTHS[m.jalali_month - 1]} {m.jalali_year}</span>
                    <span className="tabular-nums text-zinc-300">
                      {m.entries} ثبت • حال کلی {m.mood.avg === null ? "—" : fa(m.mood.avg, 2)}
                      {m.top_emotions?.length ? ` • ${m.top_emotions.map((t: any) => t.name).join("، ")}` : ""}
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5 border-t border-zinc-800 pt-3">
                <div className="text-[11px] font-semibold text-zinc-400">زمان برگشت شدت</div>
                <p className="text-[11px] text-zinc-400 leading-5">{data.recovery?.definition_fa}</p>
                <p className="text-xs text-zinc-200 tabular-nums">
                  {data.recovery?.enough
                    ? `میانه ${fa(data.recovery.median_hours)} ساعت، میانگین ${fa(data.recovery.avg_hours)} ساعت (${data.recovery.recovered} دوره از ${data.recovery.episodes})`
                    : `داده کافی نیست (${data.recovery?.recovered ?? 0} دوره کامل از ${data.recovery?.episodes ?? 0} دوره؛ حداقل ۵ دوره لازم است)`}
                </p>
                <p className="text-xs text-zinc-300 tabular-nums">
                  {data.activity_recovery?.label_fa}:{" "}
                  {data.activity_recovery?.enough
                    ? `با فعالیت میانه ${fa(data.activity_recovery.with_activity.median_hours)} ساعت (n=${data.activity_recovery.with_activity.n})، بدون فعالیت میانه ${fa(data.activity_recovery.without_activity.median_hours)} ساعت (n=${data.activity_recovery.without_activity.n})`
                    : `داده کافی نیست (با فعالیت n=${data.activity_recovery?.with_activity.n ?? 0}، بدون فعالیت n=${data.activity_recovery?.without_activity.n ?? 0})`}
                </p>
              </div>
            </>
          )}

          <div className="space-y-1.5 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">همراهی با ژورنال‌های دیگر</div>
            {(data.patterns ?? []).map((p: any) => (
              <div key={p.key} className="space-y-0.5">
                <div className="flex justify-between gap-2 text-xs">
                  <span>{p.label_fa}</span>
                  <span className="tabular-nums text-zinc-300 shrink-0">
                    {p.enough ? `r=${p.r} (${p.n} جفت)` : `داده کافی نیست (${p.n} جفت)`}
                  </span>
                </div>
                <div className="text-[10px] text-zinc-500">
                  {p.temporal_fa}
                  {p.range ? ` • ${formatDateShort(p.range.from)} تا ${formatDateShort(p.range.to)}` : ""}
                </div>
              </div>
            ))}
          </div>

          {(data.insights ?? []).length > 0 && (
            <div className="space-y-1.5 border-t border-zinc-800 pt-3">
              {(data.insights as any[]).map((insight, i) => (
                <p key={i} className="text-xs leading-6 text-zinc-200">{insight.text_fa}</p>
              ))}
            </div>
          )}
          <p className="text-[11px] text-zinc-400 leading-5">{data.note}</p>
        </>
      ) : null}
    </div>
  );
}
