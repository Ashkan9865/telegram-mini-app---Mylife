import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, wasQueued } from "../lib/api";
import {
  JALALI_MONTHS, datetimeLocalValue, formatDateShort, formatDuration, formatNum,
  formatTime, fromDatetimeLocal, jalaliParts, toLocalDateString,
} from "../lib/format";
import { normalizeNumericText, optionalNumber } from "../lib/numbers";
import type { SleepFactorState, SleepMorningState } from "../lib/sleepJournal";
export {
  emptySleepFactors, emptySleepMorning, hasFactorDetail, hasMorningDetail,
  sleepFactorPayload, sleepFactorsFromLog, sleepMorningFromLog, sleepMorningPayload,
  type SleepFactorState, type SleepMorningState,
} from "../lib/sleepJournal";
import type { SleepLog } from "../types";
import { BarChart } from "./charts";
import { Pencil } from "lucide-react";
import { Field, JalaliDateInput, SectionTitle, Slider10, SubmitButton, SuggestionInput, TypingMultiInput } from "./ui";

/**
 * Sleep Journal UI (V1.1.8; simplified V1.2.3). Quick entry stays the
 * simple pre/post check-in (plus nap, dreams, awakenings in CheckInTab);
 * everything here beyond the nap panel is the optional detailed layer,
 * grouped into foldable categories that start closed unless they already
 * hold data. The analytics dashboard lives in reports (AnalyticsTab),
 * not in the health check-in. No chip walls — compact suggestions appear
 * on focus and disappear on blur; categorical factors are plain selects.
 */

type Toast = (msg: string, err?: boolean, undo?: () => void) => void;

// --- Small controls -----------------------------------------------------

function OptionalDateTime({ label, value, onChange, hint }: {
  label: string; value: string; onChange: (v: string) => void; hint?: string;
}) {
  if (!value) {
    return (
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-zinc-300">{label}</div>
        <button type="button" onClick={() => onChange(datetimeLocalValue())}
          className="min-h-11 px-3.5 rounded-xl border border-dashed border-zinc-600 text-zinc-200 text-xs font-semibold">
          ثبت ساعت {label}
        </button>
        {hint && <p className="text-[11px] text-zinc-400 leading-5">{hint}</p>}
      </div>
    );
  }
  return (
    <Field label={label} hint={hint}>
      <div className="space-y-2">
        <JalaliDateInput withTime ariaLabel={label} value={value} onChange={onChange} />
        <button type="button" onClick={() => onChange("")}
          className="min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">
          پاک‌کردن ساعت
        </button>
      </div>
    </Field>
  );
}

function NumField({ label, value, onChange, placeholder, hint }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <input dir="ltr" inputMode="decimal" className="input-base tabular-nums"
        placeholder={placeholder} value={value} aria-label={label}
        onChange={(e) => onChange(normalizeNumericText(e.target.value))} />
    </Field>
  );
}

function SelectField({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <Field label={label}>
      <select className="input-base min-h-11" value={value} aria-label={label}
        onChange={(e) => onChange(e.target.value)}>
        <option value="">ثبت نشده</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  );
}

const Score10 = ({ label, value, onChange, low, high }: {
  label: string; value: number | null; onChange: (v: number | null) => void; low: string; high: string;
}) => <Slider10 min={1} label={label} value={value} onChange={onChange} lowLabel={low} highLabel={high} />;

// --- Detailed form sections ----------------------------------------------

/** One optional category of the detailed layer: foldable, starts open
 *  only when it already holds data (edit / restored draft), so a fresh
 *  form stays short and nothing already entered is hidden. */
function CategoryFold({ title, hasData, children }: {
  title: string; hasData: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(hasData);
  return (
    <div className="glass-row rounded-2xl">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="w-full min-h-11 px-3.5 flex items-center justify-between gap-2 text-xs font-bold text-zinc-100">
        <span>{title}{hasData ? " •" : ""}</span>
        <span aria-hidden="true" className="text-zinc-400">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="px-3.5 pb-3.5 space-y-3.5">{children}</div>}
    </div>
  );
}

export function SleepFactorFields({ value, onChange }: {
  value: SleepFactorState; onChange: (v: SleepFactorState) => void;
}) {
  const set = (patch: Partial<SleepFactorState>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-2.5">
      <p className="text-[11px] text-zinc-400 leading-5">
        همه اختیاری‌اند و دسته‌بندی‌شده‌اند؛ هر دسته را فقط اگر لازم بود باز کن.
        خالی یعنی ثبت نشده؛ صفر یعنی صریحاً «نبود» (مثلاً کافئین ۰ = نخوردم).
      </p>
      <CategoryFold title="زمان‌بندی و چرت روزانه"
        hasData={Boolean(value.bedtime || value.napMinutes)}>
        <OptionalDateTime label="رفتن به تخت" value={value.bedtime} onChange={(v) => set({ bedtime: v })} />
        <NumField label="چرت امروز (مجموع، دقیقه)" placeholder="۰ = نداشتم" value={value.napMinutes} onChange={(v) => set({ napMinutes: v })} />
      </CategoryFold>
      <CategoryFold title="کافئین و غذا"
        hasData={Boolean(value.caffeineMg || value.caffeineLast || value.lastMeal || value.lastMealNote)}>
        <NumField label="کافئین امروز (میلی‌گرم)" placeholder="مثلاً ۱۲۰" value={value.caffeineMg} onChange={(v) => set({ caffeineMg: v })} />
        <OptionalDateTime label="آخرین کافئین" value={value.caffeineLast} onChange={(v) => set({ caffeineLast: v })} />
        <OptionalDateTime label="آخرین غذا" value={value.lastMeal} onChange={(v) => set({ lastMeal: v })} />
        <Field label="یادداشت آخرین غذا">
          <input className="input-base" placeholder="اختیاری؛ مثلاً شام سنگین" value={value.lastMealNote}
            onChange={(e) => set({ lastMealNote: e.target.value })} />
        </Field>
      </CategoryFold>
      <CategoryFold title="ورزش و صفحه‌نمایش"
        hasData={Boolean(value.exerciseMinutes || value.exerciseLast || value.exerciseIntensity !== null || value.screenMinutes)}>
        <div className="grid grid-cols-2 gap-2">
          <NumField label="ورزش امروز (دقیقه)" placeholder="۰ = نداشتم" value={value.exerciseMinutes} onChange={(v) => set({ exerciseMinutes: v })} />
          <NumField label="صفحه‌نمایش قبل تخت (دقیقه)" placeholder="۰ = نداشتم" value={value.screenMinutes} onChange={(v) => set({ screenMinutes: v })} />
        </div>
        <OptionalDateTime label="پایان آخرین ورزش" value={value.exerciseLast} onChange={(v) => set({ exerciseLast: v })} />
        <Score10 label="شدت ورزش" value={value.exerciseIntensity} onChange={(v) => set({ exerciseIntensity: v })} low="سبک" high="سنگین" />
      </CategoryFold>
      <CategoryFold title="حال عصر"
        hasData={value.stressScore !== null || value.eveningMood !== null}>
        <Score10 label="استرس قبل خواب (۱ تا ۱۰)" value={value.stressScore} onChange={(v) => set({ stressScore: v })} low="آرام" high="پراسترس" />
        <Score10 label="خلق عصر (۱ تا ۱۰)" value={value.eveningMood} onChange={(v) => set({ eveningMood: v })} low="پایین" high="خوب" />
      </CategoryFold>
      <CategoryFold title="دارو و مکمل"
        hasData={Boolean(value.medicationStatus || value.medications.length || value.medicationNote)}>
        <SelectField label="دارو/مکمل شب" value={value.medicationStatus} onChange={(v) => set({ medicationStatus: v })}
          options={[["none", "نخوردم"], ["taken", "خوردم"]]} />
        <TypingMultiInput label="نام دارو/مکمل" selected={value.medications}
          onChange={(v) => set({ medications: v })}
          suggestions={["منیزیم", "ملاتونین", "ویتامین D", "امگا ۳", "کراتین"]}
          placeholder="تایپ کن یا از پیشنهادها انتخاب کن" />
        <Field label="یادداشت دارو">
          <input className="input-base" placeholder="اختیاری" value={value.medicationNote}
            onChange={(e) => set({ medicationNote: e.target.value })} />
        </Field>
      </CategoryFold>
      <CategoryFold title="محیط خواب و یادداشت"
        hasData={Boolean(value.envNoise || value.envLight || value.envTemp || value.envNote || value.factorsNote)}>
        <div className="grid grid-cols-3 gap-2">
          <SelectField label="صدای محیط" value={value.envNoise} onChange={(v) => set({ envNoise: v })}
            options={[["quiet", "ساکت"], ["moderate", "متوسط"], ["noisy", "پرسروصدا"]]} />
          <SelectField label="نور محیط" value={value.envLight} onChange={(v) => set({ envLight: v })}
            options={[["dark", "تاریک"], ["dim", "کم‌نور"], ["bright", "روشن"]]} />
          <SelectField label="دمای اتاق" value={value.envTemp} onChange={(v) => set({ envTemp: v })}
            options={[["cold", "سرد"], ["comfortable", "مناسب"], ["warm", "گرم"], ["hot", "داغ"]]} />
        </div>
        <Field label="یادداشت محیط">
          <SuggestionInput ariaLabel="یادداشت محیط" placeholder="تایپ کن؛ یا یادداشت خودت"
            value={value.envNote} onChange={(v) => set({ envNote: v })}
            suggestions={["اتاق خنک و تاریک بود", "صدای خیابان می‌آمد", "نور راهرو اذیت می‌کرد", "پتو سنگین بود"].map((x) => ({ value: x }))} />
        </Field>
        <Field label="یادداشت عامل‌های امشب">
          <textarea className="input-base" rows={2} placeholder="اختیاری" value={value.factorsNote}
            onChange={(e) => set({ factorsNote: e.target.value })} />
        </Field>
      </CategoryFold>
    </div>
  );
}

export function SleepMorningFields({ value, onChange }: {
  value: SleepMorningState; onChange: (v: SleepMorningState) => void;
}) {
  const set = (patch: Partial<SleepMorningState>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-2.5">
      <p className="text-[11px] text-zinc-400 leading-5">
        همه اختیاری‌اند و دسته‌بندی‌شده‌اند. با ساعت به‌خواب‌رفتن و بیداری، مدت و
        بازده دقیق حساب می‌شود. امتیازها ۱ تا ۱۰ و هر کدام جدا؛ خالی یعنی ثبت نشده.
      </p>
      <CategoryFold title="ساعت‌های خواب"
        hasData={Boolean(value.onset || value.wake || value.outOfBed)}>
        <OptionalDateTime label="به‌خواب‌رفتن (تقریبی)" value={value.onset} onChange={(v) => set({ onset: v })} />
        <OptionalDateTime label="بیدارشدن نهایی" value={value.wake} onChange={(v) => set({ wake: v })} />
        <OptionalDateTime label="بیرون‌آمدن از تخت" value={value.outOfBed} onChange={(v) => set({ outOfBed: v })} />
      </CategoryFold>
      <CategoryFold title="کیفیت خواب"
        hasData={[value.qualityOverall, value.satisfaction, value.restfulness, value.morningEnergy].some((v) => v !== null)}>
        <Score10 label="کیفیت کلی خواب" value={value.qualityOverall} onChange={(v) => set({ qualityOverall: v })} low="خیلی بد" high="عالی" />
        <Score10 label="رضایت از خواب" value={value.satisfaction} onChange={(v) => set({ satisfaction: v })} low="ناراضی" high="کاملاً راضی" />
        <Score10 label="سرحالی بعد خواب" value={value.restfulness} onChange={(v) => set({ restfulness: v })} low="اصلاً" high="کاملاً سرحال" />
        <Score10 label="انرژی صبح" value={value.morningEnergy} onChange={(v) => set({ morningEnergy: v })} low="بی‌انرژی" high="پرانرژی" />
      </CategoryFold>
      <CategoryFold title="وضعیت صبح"
        hasData={[value.sleepiness, value.physicalFatigue, value.mentalFatigue, value.concentration, value.morningMood, value.motivation].some((v) => v !== null)}>
        <Score10 label="خواب‌آلودگی صبح" value={value.sleepiness} onChange={(v) => set({ sleepiness: v })} low="هوشیار" high="خیلی خواب‌آلود" />
        <Score10 label="خستگی جسمی" value={value.physicalFatigue} onChange={(v) => set({ physicalFatigue: v })} low="ندارم" high="زیاد" />
        <Score10 label="خستگی ذهنی" value={value.mentalFatigue} onChange={(v) => set({ mentalFatigue: v })} low="ندارم" high="زیاد" />
        <Score10 label="تمرکز صبح" value={value.concentration} onChange={(v) => set({ concentration: v })} low="کم" high="زیاد" />
        <Score10 label="خلق صبح" value={value.morningMood} onChange={(v) => set({ morningMood: v })} low="پایین" high="خوب" />
        <Score10 label="انگیزه صبح" value={value.motivation} onChange={(v) => set({ motivation: v })} low="کم" high="زیاد" />
      </CategoryFold>
    </div>
  );
}

// --- Nap logging (simple check-in; stays in health, V1.2.3) ---------------

/**
 * Nap logging, moved here from the old SleepInsights panel so removing
 * analysis from the health check-in does not remove the nap form.
 * ONE typing field for duration is primary; ready durations are only
 * compact suggestions under that field while it is focused (all of them
 * on focus, filtered while typing) — never a wall of buttons.
 * Start/end (Jalali) and duration stay in sync; recent naps are editable.
 */
export function SleepNapPanel({ logs, onToast, onChanged }: {
  logs: SleepLog[]; onToast: Toast; onChanged: () => void;
}) {
  const [napStart, setNapStart] = useState(() => datetimeLocalValue(new Date(Date.now() - 30 * 60000)));
  const [napEnd, setNapEnd] = useState(() => datetimeLocalValue());
  const [durationText, setDurationText] = useState("30");
  const [durationFocused, setDurationFocused] = useState(false);
  const [durationTyped, setDurationTyped] = useState(false);
  const [editingNap, setEditingNap] = useState<SleepLog | null>(null);
  const [saving, setSaving] = useState(false);

  const syncDurationFromTimes = (start: string, end: string) => {
    const a = fromDatetimeLocal(start); const b = fromDatetimeLocal(end);
    if (a && b) {
      const m = Math.round((Date.parse(b) - Date.parse(a)) / 60000);
      if (m > 0) setDurationText(String(m));
    }
  };
  const applyDuration = (text: string, typed = false) => {
    const clean = normalizeNumericText(text);
    setDurationText(clean);
    setDurationTyped(typed);
    const minutes = Number(clean);
    const endIso = fromDatetimeLocal(napEnd);
    if (Number.isFinite(minutes) && minutes > 0 && minutes <= 720 && endIso) {
      setNapStart(datetimeLocalValue(new Date(Date.parse(endIso) - minutes * 60000)));
    }
  };
  const changeStart = (v: string) => { setNapStart(v); syncDurationFromTimes(v, napEnd); };
  const changeEnd = (v: string) => { setNapEnd(v); syncDurationFromTimes(napStart, v); };

  function resetForm() {
    setEditingNap(null);
    setNapEnd(datetimeLocalValue());
    setNapStart(datetimeLocalValue(new Date(Date.now() - 30 * 60000)));
    setDurationText("30");
    setDurationTyped(false);
  }
  function startEdit(n: SleepLog) {
    setEditingNap(n);
    const end = n.ended_at || n.timestamp;
    const start = n.started_at || (n.duration_minutes
      ? new Date(Date.parse(end) - n.duration_minutes * 60000).toISOString() : end);
    setNapStart(datetimeLocalValue(start));
    setNapEnd(datetimeLocalValue(end));
    setDurationText(String(n.duration_minutes ?? Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 60000))));
    setDurationTyped(false);
  }

  async function saveNap() {
    const startIso = fromDatetimeLocal(napStart);
    const endIso = fromDatetimeLocal(napEnd);
    const minutes = Number(normalizeNumericText(durationText));
    if (!startIso || !endIso) return onToast("ساعت شروع و پایان چرت را هر دو وارد کن", true);
    if (Date.parse(endIso) <= Date.parse(startIso)) return onToast("ساعت پایان چرت باید بعد از شروع باشد", true);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 720) return onToast("مدت چرت را به دقیقه وارد کن", true);
    setSaving(true);
    try {
      const payload = { started_at: startIso, ended_at: endIso, duration_minutes: Math.round(minutes) };
      const res = editingNap
        ? await api.patch<any>(`/api/sleep/${editingNap.id}`, payload)
        : await api.post<any>("/api/sleep/nap", payload);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : editingNap ? "چرت ویرایش شد" : "چرت ثبت شد");
      resetForm(); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت چرت", true); }
    finally { setSaving(false); }
  }
  const recentNaps = logs
    .filter((s) => s.sleep_kind === "nap" || (s.note || "").includes("چرت"))
    .slice(0, 5);
  const suggestions = [20, 30, 45, 60, 90]
    .filter((m) => !durationTyped || !durationText || String(m).startsWith(normalizeNumericText(durationText)));

  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>{editingNap ? "ویرایش چرت" : "ثبت چرت"}</SectionTitle>
      <div className="space-y-2">
        <Field label="مدت چرت (دقیقه)">
          <input dir="ltr" inputMode="numeric" className="input-base tabular-nums" placeholder="مثلاً ۳۵"
            aria-label="مدت چرت به دقیقه" value={durationText}
            onChange={(e) => applyDuration(e.target.value, true)}
            onFocus={() => { setDurationFocused(true); setDurationTyped(false); }}
            onBlur={() => setDurationFocused(false)} />
          {durationFocused && suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1.5" role="listbox" aria-label="پیشنهاد مدت چرت">
              {suggestions.map((m) => (
                <button key={m} type="button" role="option" aria-selected={durationText === String(m)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyDuration(String(m))}
                  className="min-h-11 px-3 rounded-full text-xs font-medium border border-sky-500/40 bg-sky-600/15 text-sky-100">
                  {m} دقیقه
                </button>
              ))}
            </div>
          )}
        </Field>
        <div className="grid grid-cols-1 gap-2">
          <Field label="شروع چرت (تاریخ شمسی و ساعت)">
            <JalaliDateInput withTime ariaLabel="شروع چرت" value={napStart} onChange={changeStart} />
          </Field>
          <Field label="پایان چرت (تاریخ شمسی و ساعت)">
            <JalaliDateInput withTime ariaLabel="پایان چرت" value={napEnd} onChange={changeEnd} />
          </Field>
          <button type="button" onClick={() => changeEnd(datetimeLocalValue())}
            className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-semibold">پایان = الان</button>
        </div>
        <SubmitButton variant="secondary" loading={saving} onClick={saveNap}>
          {editingNap ? "ذخیره ویرایش چرت" : "ثبت چرت"}
        </SubmitButton>
        {editingNap && (
          <button type="button" onClick={resetForm}
            className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-semibold">لغو ویرایش</button>
        )}
        {recentNaps.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-zinc-400">چرت‌های اخیر</div>
            {recentNaps.map((n) => (
              <div key={n.id} className="glass-row rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2">
                <span className="tabular-nums" dir="ltr">
                  {n.started_at && n.ended_at
                    ? `${formatTime(n.started_at)} – ${formatTime(n.ended_at)}`
                    : formatTime(n.timestamp)}
                </span>
                <span className="text-zinc-300">
                  {n.duration_minutes ? formatDuration(n.duration_minutes) : ""} • {formatDateShort(n.local_date)}
                </span>
                <button type="button" onClick={() => startEdit(n)} aria-label="ویرایش این چرت"
                  className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-semibold inline-flex items-center gap-1">
                  <Pencil className="w-3.5 h-3.5" /> ویرایش
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// --- Analytics dashboard --------------------------------------------------

interface MetricAvg { avg: number | null; n: number }
const cell = (label: string, m: MetricAvg | undefined, fmt: (v: number) => string) => (
  <div className="glass-row rounded-2xl p-2.5 text-center" key={label}>
    <div className="text-[11px] text-zinc-400">{label}</div>
    <div className="text-sm font-bold tabular-nums mt-0.5">
      {!m || m.avg === null ? "—" : fmt(m.avg)}
    </div>
    <div className="text-[10px] text-zinc-400">{m && m.n ? `از ${m.n} شب` : "ثبت نشده"}</div>
  </div>
);

const SOURCE_FA: Record<string, string> = {
  timestamps: "از ساعت‌های ثبت‌شده",
  recorded_duration: "مدت ثبت‌شده",
  recorded: "ثبت‌شده",
  bed_to_wake: "از رفتن به تخت تا بیداری",
  pre_sleep_timestamp: "از ساعت چک‌این قبل خواب",
  post_sleep_timestamp: "از ساعت چک‌این بیداری",
};
const QUALITY_FLAG_FA: Record<string, string> = {
  awakenings_duration_partial: "مدت بعضی بیداری‌ها ثبت نشده؛ مجموع بیداری نامعلوم است",
  onset_before_bedtime: "ساعت به‌خواب‌رفتن قبل از رفتن به تخت ثبت شده",
  out_of_bed_before_bedtime: "بیرون‌آمدن از تخت قبل از رفتن به تخت ثبت شده",
  awakenings_exceed_sleep_period: "مجموع بیداری از بازه خواب بیشتر است",
  tst_exceeds_tib: "مدت خواب از زمان در تخت بیشتر شده؛ بازده حساب نشد",
};
const GROUP_FA: Record<string, string> = {
  behavioral: "رفتاری (عامل عصر ← همان شب)",
  psychological: "روانی",
  cross_sleep_to_day: "خواب ← همان روز",
  cross_day_to_sleep: "روز ← خواب آن شب",
};

export function SleepAnalyticsPanel({ onToast, onEditLog, refreshKey = 0 }: {
  onToast: Toast;
  onEditLog?: (id: number) => void;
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
  const [targetHours, setTargetHours] = useState("");
  const [baselineDays, setBaselineDays] = useState("");
  const [targetBed, setTargetBed] = useState("");
  const [targetWake, setTargetWake] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  const query = applied
    ? `/api/sleep/analytics?from=${applied.from}&to=${applied.to}`
    : `/api/sleep/analytics?days=${days}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<any>(query);
      setData(r);
      setErr("");
      setTargetHours(String((r.settings?.sleep_target_minutes ?? 480) / 60));
      setBaselineDays(String(r.settings?.sleep_baseline_days ?? 28));
      setTargetBed(r.settings?.sleep_target_bedtime ?? "");
      setTargetWake(r.settings?.sleep_target_wake_time ?? "");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "تحلیل خواب در دسترس نیست");
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function saveSettings() {
    const hours = optionalNumber(targetHours, "هدف خواب (ساعت)", { min: 2 });
    const base = optionalNumber(baselineDays, "پنجره خط مبنا (روز)", { min: 7, integer: true });
    if (!hours.ok) return onToast(hours.error, true);
    if (!base.ok) return onToast(base.error, true);
    if (hours.value === null || hours.value > 16) return onToast("هدف خواب باید بین ۲ تا ۱۶ ساعت باشد", true);
    if (base.value === null || base.value > 180) return onToast("خط مبنا باید ۷ تا ۱۸۰ روز باشد", true);
    setSavingSettings(true);
    try {
      await api.put("/api/settings/phase13", {
        sleep_target_minutes: Math.round(hours.value * 60),
        sleep_baseline_days: base.value,
        sleep_target_bedtime: targetBed || null,
        sleep_target_wake_time: targetWake || null,
      });
      onToast("هدف و خط مبنای خواب ذخیره شد");
      await load();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "ذخیره تنظیم خواب نشد", true);
    } finally {
      setSavingSettings(false);
    }
  }

  const dailyPoints = useMemo(
    () => (data?.trends?.daily ?? []).map((d: any) => ({
      label: `${jalaliParts(d.date).d}/${jalaliParts(d.date).m}`,
      value: d.tst_minutes === null ? null : Math.round((d.tst_minutes / 60) * 10) / 10,
    })),
    [data]
  );

  const s = data?.summary;
  const sessionsByMonth = useMemo(() => {
    const groups = new Map<string, any[]>();
    for (const sess of data?.sessions ?? []) {
      const j = jalaliParts(sess.date);
      const key = `${JALALI_MONTHS[j.m - 1]} ${j.y}`;
      groups.set(key, [...(groups.get(key) ?? []), sess]);
    }
    return [...groups.entries()];
  }, [data]);

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <SectionTitle>تحلیل ژورنال خواب</SectionTitle>
        <div className="flex gap-1.5" role="group" aria-label="بازه تحلیل خواب">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" aria-pressed={!applied && days === d}
              onClick={() => { setDays(d); setApplied(null); setCustom(false); }}
              className={`min-h-11 px-3 rounded-xl text-xs font-semibold border ${!applied && days === d ? "bg-sky-600/25 border-sky-400 text-sky-100" : "border-zinc-700 text-zinc-300"}`}>
              {d} روز
            </button>
          ))}
          <button type="button" aria-pressed={custom} onClick={() => setCustom(!custom)}
            className={`min-h-11 px-3 rounded-xl text-xs font-semibold border ${custom ? "bg-sky-600/25 border-sky-400 text-sky-100" : "border-zinc-700 text-zinc-300"}`}>
            بازه دلخواه
          </button>
        </div>
      </div>

      {custom && (
        <div className="space-y-2">
          <Field label="از تاریخ (شمسی)">
            <JalaliDateInput ariaLabel="از تاریخ تحلیل خواب" value={from} onChange={setFrom} />
          </Field>
          <Field label="تا تاریخ (شمسی)">
            <JalaliDateInput ariaLabel="تا تاریخ تحلیل خواب" value={to || toLocalDateString()} onChange={setTo} />
          </Field>
          <button type="button" disabled={!from}
            onClick={() => setApplied({ from, to: to || toLocalDateString() })}
            className="w-full min-h-11 rounded-xl bg-sky-600 text-white text-sm font-bold disabled:opacity-50">
            اعمال بازه
          </button>
        </div>
      )}

      {loading && !data ? (
        <p className="text-xs text-zinc-400">در حال بارگذاری تحلیل خواب…</p>
      ) : err && !data ? (
        <p className="text-xs text-amber-200 leading-6">
          تحلیل خواب در دسترس نیست ({err}). اگر تازه به‌روزرسانی کرده‌ای، اول مهاجرت ۰۰۱۲ و دیپلوی بک‌اند لازم است.
        </p>
      ) : !data ? null : (
        <>
          <p className="text-[11px] text-zinc-400 leading-5">
            {formatDateShort(data.range.from)} تا {formatDateShort(data.range.to)} •{" "}
            {data.nights_complete} شب کامل
            {data.nights_incomplete ? ` و ${data.nights_incomplete} ثبت ناتمام` : ""}
            {!data.enough_data && " • برای الگوی قابل اعتماد دست‌کم ۵ شب کامل لازم است؛ داده کافی نیست."}
          </p>

          <div className="grid grid-cols-3 gap-2">
            {cell("میانگین مدت خواب", s.tst_minutes, (v) => formatDuration(Math.round(v)))}
            {cell("زمان در تخت", s.tib_minutes, (v) => formatDuration(Math.round(v)))}
            {cell("بازده خواب", s.efficiency_pct, (v) => `${formatNum(v, 1)}٪`)}
            {cell("زمان به‌خواب‌رفتن", s.latency_minutes, (v) => `${Math.round(v)} دقیقه`)}
            {cell("بیداری وسط خواب", s.waso_minutes, (v) => `${Math.round(v)} دقیقه`)}
            {cell("تعداد بیداری", s.awakenings_count, (v) => formatNum(v, 1))}
            {cell("کیفیت کلی (۱۰)", s.quality_overall, (v) => formatNum(v, 1))}
            {cell("رضایت از خواب", s.quality_satisfaction, (v) => formatNum(v, 1))}
            {cell("سرحالی", s.restfulness, (v) => formatNum(v, 1))}
            {cell("انرژی صبح", s.morning_energy, (v) => formatNum(v, 1))}
            {cell("تمرکز صبح", s.morning.concentration, (v) => formatNum(v, 1))}
            {cell("خلق صبح", s.morning.mood, (v) => formatNum(v, 1))}
          </div>

          <div className="glass-row rounded-2xl p-3 text-xs leading-6 space-y-1">
            <div className="font-semibold">بدهی خواب نسبت به هدف {formatDuration(data.debt.target_minutes)}</div>
            {data.debt.total_debt_minutes === null ? (
              <div className="text-zinc-400">مدت خواب هیچ شبی در این بازه ثبت نشده؛ بدهی حساب نمی‌شود.</div>
            ) : (
              <div>
                مجموع کمبود: <b className="tabular-nums">{formatDuration(data.debt.total_debt_minutes)}</b>
                {" "}در {data.debt.nights_below_target} شب زیر هدف از {data.debt.nights_with_tst} شب دارای مدت
                {" "}(پوشش {formatNum(data.debt.coverage_pct, 0)}٪ روزهای بازه).
                میانگین تراز هر شب: <b className="tabular-nums" dir="ltr">{data.debt.avg_nightly_balance_minutes > 0 ? "+" : ""}{data.debt.avg_nightly_balance_minutes} min</b>
              </div>
            )}
            <div className="text-[11px] text-zinc-400">{data.debt.note}</div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {cell("میانگین رفتن به تخت", { avg: data.consistency.bedtime_mean ? 1 : null, n: data.consistency.bedtime_n }, () => data.consistency.bedtime_mean)}
            {cell("میانگین بیداری", { avg: data.consistency.wake_mean ? 1 : null, n: data.consistency.wake_n }, () => data.consistency.wake_mean)}
            {cell("نقطه میانی خواب", { avg: data.consistency.midpoint_mean ? 1 : null, n: data.consistency.midpoint_n }, () => data.consistency.midpoint_mean)}
          </div>
          <p className="text-[11px] text-zinc-400 leading-5">
            پراکندگی ساعت تخت ±{data.consistency.bedtime_stddev_minutes ?? "—"} دقیقه،
            بیداری ±{data.consistency.wake_stddev_minutes ?? "—"} دقیقه
            {data.consistency.social_jetlag_minutes !== null &&
              ` • جت‌لگ اجتماعی ${data.consistency.social_jetlag_minutes} دقیقه`}
            {data.consistency.bedtime_target_deviation_minutes !== null &&
              ` • انحراف از ساعت هدف تخت ${data.consistency.bedtime_target_deviation_minutes} دقیقه`}
            {data.consistency.wake_target_deviation_minutes !== null &&
              ` • انحراف از ساعت هدف بیداری ${data.consistency.wake_target_deviation_minutes} دقیقه`}
            {data.naps.count > 0 &&
              ` • چرت: ${data.naps.count} بار، مجموع ${data.naps.total_minutes === null ? "—" : formatDuration(data.naps.total_minutes)}`}
          </p>

          <div>
            <div className="text-[11px] font-semibold text-zinc-400 mb-1">روند مدت خواب روزانه (ساعت)</div>
            <BarChart points={dailyPoints} color="#38BDF8" format={(v) => `${formatNum(v, 1)}h`} />
          </div>

          {(data.trends.weekly.length > 0 || data.trends.monthly.length > 0) && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-zinc-400">روند هفتگی و ماهیانه شمسی</div>
              {data.trends.weekly.map((w: any) => (
                <div key={w.key} className="flex justify-between gap-2 text-xs">
                  <span>هفته از {formatDateShort(w.week_start)} ({w.nights} شب)</span>
                  <span className="tabular-nums text-zinc-300">
                    {w.tst_minutes.avg === null ? "—" : formatDuration(Math.round(w.tst_minutes.avg))}
                    {w.quality_overall.avg !== null && ` • کیفیت ${formatNum(w.quality_overall.avg, 1)}`}
                  </span>
                </div>
              ))}
              {data.trends.monthly.map((m: any) => (
                <div key={m.key} className="flex justify-between gap-2 text-xs">
                  <span>{JALALI_MONTHS[m.jalali_month - 1]} {m.jalali_year} ({m.nights} شب)</span>
                  <span className="tabular-nums text-zinc-300">
                    {m.tst_minutes.avg === null ? "—" : formatDuration(Math.round(m.tst_minutes.avg))}
                    {m.efficiency_pct.avg !== null && ` • بازده ${formatNum(m.efficiency_pct.avg, 0)}٪`}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">توزیع مدت خواب</div>
            {data.distribution.tst.buckets.map((b: any) => (
              <div key={b.key} className="flex items-center gap-2 text-xs">
                <span className="w-28 shrink-0">{b.label_fa}</span>
                <span className="flex-1 h-2 rounded bg-zinc-800 overflow-hidden">
                  <span className="block h-full bg-sky-500/70"
                    style={{ width: `${data.distribution.tst.n ? (b.count / data.distribution.tst.n) * 100 : 0}%` }} />
                </span>
                <span className="tabular-nums text-zinc-300 w-10 text-left">{b.count} شب</span>
              </div>
            ))}
            <p className="text-[11px] text-zinc-400">
              کیفیت کلی: {data.distribution.quality_overall.buckets.map((b: any) => `${b.label_fa}: ${b.count}`).join(" • ")}
              {" "}({data.distribution.quality_overall.n} شب)
            </p>
          </div>

          <div className="glass-row rounded-2xl p-3 text-xs leading-6 space-y-1">
            <div className="font-semibold">
              خط مبنا: ۷ روز اخیر در برابر {data.baseline.baseline_days} روز پیش از آن
            </div>
            {([
              ["مدت خواب", data.baseline.tst_minutes, (v: number) => formatDuration(Math.round(v))],
              ["کیفیت کلی", data.baseline.quality_overall, (v: number) => formatNum(v, 1)],
              ["بازده", data.baseline.efficiency_pct, (v: number) => `${formatNum(v, 1)}٪`],
              ["زمان به‌خواب‌رفتن", data.baseline.latency_minutes, (v: number) => `${Math.round(v)} دقیقه`],
              ["انرژی صبح", data.baseline.morning_energy, (v: number) => formatNum(v, 1)],
            ] as const).map(([label, m, fmt]) => (
              <div key={label} className="flex justify-between gap-2">
                <span>{label}</span>
                <span className="tabular-nums text-zinc-300">
                  {m.enough
                    ? `${fmt(m.recent.avg)} در برابر ${fmt(m.baseline.avg)} (${m.delta > 0 ? "+" : ""}${formatNum(m.delta, 1)})`
                    : `داده کافی نیست (اخیر ${m.recent.n} شب، مبنا ${m.baseline.n} شب)`}
                </span>
              </div>
            ))}
          </div>

          {data.insights.length > 0 && (
            <div className="space-y-1.5 border-t border-zinc-800 pt-3">
              <div className="text-[11px] font-semibold text-zinc-400">بینش‌های توصیفی (نه تشخیص، نه علت)</div>
              {data.insights.map((ins: any, i: number) => (
                <p key={i} className="text-xs leading-6 text-zinc-200">• {ins.text_fa}</p>
              ))}
            </div>
          )}

          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">الگوها و همراهی‌ها</div>
            {Object.entries(GROUP_FA).map(([group, label]) => (
              <div key={group} className="space-y-1">
                <div className="text-[11px] font-semibold text-zinc-300">{label}</div>
                {data.patterns.filter((p: any) => p.group === group).map((p: any) => (
                  <div key={p.key} className="flex justify-between gap-2 text-xs leading-5">
                    <span>{p.label_fa}</span>
                    <span className="tabular-nums text-zinc-300 shrink-0">
                      {p.enough
                        ? `r=${p.r} (${p.n} شب)`
                        : `داده کافی نیست (${p.n} شب)`}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            {Object.entries(data.categorical).map(([key, cat]: [string, any]) =>
              cat.groups.length ? (
                <div key={key} className="space-y-1">
                  <div className="text-[11px] font-semibold text-zinc-300">
                    {{ environment_noise: "صدای محیط", environment_light: "نور محیط", environment_temperature: "دمای اتاق", medication_status: "دارو/مکمل شب" }[key]}
                  </div>
                  {cat.groups.map((g: any) => (
                    <div key={g.key} className="flex justify-between gap-2 text-xs">
                      <span>{g.label_fa} ({g.n} شب)</span>
                      <span className="tabular-nums text-zinc-300">
                        {g.tst_minutes.avg !== null && formatDuration(Math.round(g.tst_minutes.avg))}
                        {g.quality_overall.avg !== null && ` • کیفیت ${formatNum(g.quality_overall.avg, 1)}`}
                        {g.tst_minutes.avg === null && g.quality_overall.avg === null && "—"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null
            )}
            <p className="text-[11px] text-zinc-400 leading-5">{data.note}</p>
          </div>

          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">هدف و خط مبنا</div>
            <div className="grid grid-cols-2 gap-2">
              <NumField label="هدف خواب (ساعت)" value={targetHours} onChange={setTargetHours} placeholder="۸" />
              <NumField label="پنجره خط مبنا (روز)" value={baselineDays} onChange={setBaselineDays} placeholder="۲۸" />
              <Field label="ساعت هدف رفتن به تخت">
                <input type="time" dir="ltr" className="input-base tabular-nums" value={targetBed}
                  aria-label="ساعت هدف رفتن به تخت" onChange={(e) => setTargetBed(e.target.value)} />
              </Field>
              <Field label="ساعت هدف بیداری">
                <input type="time" dir="ltr" className="input-base tabular-nums" value={targetWake}
                  aria-label="ساعت هدف بیداری" onChange={(e) => setTargetWake(e.target.value)} />
              </Field>
            </div>
            <button type="button" disabled={savingSettings} onClick={saveSettings}
              className="w-full min-h-11 rounded-xl border border-sky-500/50 text-sky-100 text-sm font-bold disabled:opacity-50">
              {savingSettings ? "در حال ذخیره…" : "ذخیره هدف خواب"}
            </button>
          </div>

          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">جلسه‌های خواب (تقویم شمسی)</div>
            {sessionsByMonth.length === 0 && (
              <p className="text-xs text-zinc-400">در این بازه جلسه خوابی ثبت نشده است.</p>
            )}
            {sessionsByMonth.map(([month, sessList]) => (
              <div key={month} className="space-y-1.5">
                <div className="text-xs font-bold text-zinc-200">{month}</div>
                {sessList.map((sess: any) => (
                  <details key={sess.pair_id} className="glass-row rounded-2xl p-3">
                    <summary className="text-xs cursor-pointer leading-6">
                      <b>{formatDateShort(sess.date)}</b>
                      {sess.complete ? "" : " • ناتمام"}
                      {sess.tst_minutes !== null && ` • خواب ${formatDuration(sess.tst_minutes)}`}
                      {sess.efficiency_pct !== null && ` • بازده ${formatNum(sess.efficiency_pct, 0)}٪`}
                      {sess.quality_overall !== null && ` • کیفیت ${sess.quality_overall}/۱۰`}
                      {sess.bedtime_clock && sess.wake_clock && (
                        <span className="tabular-nums" dir="ltr"> • {sess.bedtime_clock}–{sess.wake_clock}</span>
                      )}
                    </summary>
                    <div className="text-xs leading-6 text-zinc-300 mt-2 space-y-1">
                      <div>
                        رفتن به تخت: {sess.bedtime_at ? `${formatDateShort(sess.bedtime_at)}، ${formatTime(sess.bedtime_at)}` : "—"}
                        {sess.bedtime_source && ` (${SOURCE_FA[sess.bedtime_source] ?? sess.bedtime_source})`}
                        {" • "}به‌خواب‌رفتن: {sess.sleep_onset_at ? formatTime(sess.sleep_onset_at) : "—"}
                        {" • "}بیداری: {sess.wake_at ? formatTime(sess.wake_at) : "—"}
                        {" • "}بیرون از تخت: {sess.out_of_bed_at ? formatTime(sess.out_of_bed_at) : "—"}
                        {" • "}منطقه زمانی: {sess.timezone}
                      </div>
                      <div className="tabular-nums">
                        مدت خواب: {sess.tst_minutes === null ? "—" : formatDuration(sess.tst_minutes)}
                        {sess.tst_source && ` (${SOURCE_FA[sess.tst_source] ?? sess.tst_source})`}
                        {" • "}در تخت: {sess.tib_minutes === null ? "—" : formatDuration(sess.tib_minutes)}
                        {" • "}به‌خواب‌رفتن: {sess.latency_minutes === null ? "—" : `${sess.latency_minutes} دقیقه`}
                        {" • "}بیداری وسط خواب: {sess.awakenings_count ?? "—"} بار
                        {sess.awakenings_total_minutes !== null && `، مجموع ${sess.awakenings_total_minutes} دقیقه`}
                        {sess.dreams_count > 0 && ` • رویا: ${sess.dreams_count}`}
                      </div>
                      <div className="tabular-nums">
                        کیفیت کلی {sess.quality_overall ?? "—"}/۱۰ • رضایت {sess.quality_satisfaction ?? "—"} •
                        سرحالی {sess.restfulness ?? "—"} • انرژی صبح {sess.morning_energy ?? "—"} •
                        خواب‌آلودگی {sess.morning.morning_sleepiness_score ?? "—"} •
                        تمرکز {sess.morning.concentration_score ?? "—"} •
                        خلق {sess.morning.morning_mood_score ?? "—"} •
                        انگیزه {sess.morning.motivation_score ?? "—"}
                        {sess.legacy_quality !== null && ` • کیفیت قدیمی ${sess.legacy_quality}/۵`}
                      </div>
                      <div className="tabular-nums">
                        کافئین {sess.factors.caffeine_mg ?? "—"}mg
                        {sess.factors.caffeine_hours_before_bed !== null && ` (${formatNum(sess.factors.caffeine_hours_before_bed, 1)} ساعت قبل تخت)`}
                        {" • "}استرس {sess.factors.stress_score ?? "—"}/۱۰
                        {" • "}صفحه {sess.factors.screen_minutes_before_bed ?? "—"} دقیقه
                        {" • "}ورزش {sess.factors.exercise_minutes ?? "—"} دقیقه
                        {" • "}چرت {sess.factors.nap_minutes_daytime ?? "—"} دقیقه
                        {sess.factors.medications?.length > 0 && ` • دارو: ${sess.factors.medications.join("، ")}`}
                      </div>
                      {sess.data_quality?.map((q: string) => (
                        <div key={q} className="text-amber-200">{QUALITY_FLAG_FA[q] ?? q}</div>
                      ))}
                      {sess.note && <div>{sess.note}</div>}
                      {onEditLog && (sess.pre_id || sess.post_id) && (
                        <div className="flex gap-1.5 pt-1">
                          {sess.pre_id && (
                            <button type="button" onClick={() => onEditLog(sess.pre_id)}
                              className="flex-1 min-h-11 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 text-xs font-semibold">
                              ویرایش قبل خواب
                            </button>
                          )}
                          {sess.post_id && (
                            <button type="button" onClick={() => onEditLog(sess.post_id)}
                              className="flex-1 min-h-11 rounded-xl bg-sky-600/20 border border-sky-500/40 text-sky-100 text-xs font-semibold">
                              ویرایش بیداری
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
