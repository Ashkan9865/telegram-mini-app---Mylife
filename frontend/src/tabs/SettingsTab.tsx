import React, { useEffect, useState } from "react";
import { Dumbbell, CandlestickChart, Wallet, HeartPulse, CalendarCheck2, ChevronLeft, Globe2, Sparkles } from "lucide-react";
import { api } from "../lib/api";
import { DEFAULT_TIMEZONE, getAppTimezone, setAppTimezone } from "../lib/format";
import { LiveClock, SectionTitle } from "../components/ui";
import { CheckinReminderSettings } from "../components/healthPanels";
import { BackupPanel } from "../components/backupSearch";
import { APP_VERSION, PREVIOUS_APP_VERSION } from "../lib/version";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

/** Central settings = overview + global choices (timezone, AI level, backup
 *  status). Editing lists/defaults happens inside each section. */


const TIMEZONES: { value: string; label: string }[] = [
  { value: "Asia/Tehran", label: "تهران (Asia/Tehran) — پیش‌فرض" },
  { value: "Asia/Dubai", label: "دبی (Asia/Dubai)" },
  { value: "UTC", label: "UTC" },
  { value: "Asia/Baghdad", label: "بغداد (Asia/Baghdad)" },
  { value: "Asia/Kabul", label: "کابل (Asia/Kabul)" },
  { value: "Europe/Istanbul", label: "استانبول (Europe/Istanbul)" },
  { value: "Europe/Berlin", label: "برلین (Europe/Berlin)" },
  { value: "Europe/London", label: "لندن (Europe/London)" },
  { value: "America/New_York", label: "نیویورک (America/New_York)" },
  { value: "America/Los_Angeles", label: "لس‌آنجلس (America/Los_Angeles)" },
];

const SECTIONS = [
  { id: "gym", label: "باشگاه", desc: "حرکات Push/Pull/Legs، ست و تکرار (فقط تمرین)", Icon: Dumbbell, grad: "from-rose-500/30 to-rose-500/5 border-rose-500/40" },
  { id: "trading", label: "ترید", desc: "کوین‌ها، صرافی، تایم‌فریم، استراتژی، سرمایه اولیه، ریسک ثابت، کارمزد، اهرم و R:R", Icon: CandlestickChart, grad: "from-indigo-500/30 to-indigo-500/5 border-indigo-500/40" },
  { id: "finance", label: "مالی", desc: "دسته‌های جدا خرج، درآمد و پس‌انداز", Icon: Wallet, grad: "from-emerald-500/30 to-emerald-500/5 border-emerald-500/40" },
  { id: "checkin", label: "سلامت", desc: "خواب، غذا، قرص و مکمل", Icon: HeartPulse, grad: "from-sky-500/30 to-sky-500/5 border-sky-500/40" },
  { id: "today", label: "امروز و فعالیت", desc: "پیش‌تنظیم فعالیت روز و چیدمان داشبورد", Icon: CalendarCheck2, grad: "from-amber-500/30 to-amber-500/5 border-amber-500/40" },
];

/** Live preview of a candidate timezone, independent of the saved one. */
function tzPreview(tz: string, now: Date): string {
  try {
    const jalali = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric",
    }).format(now);
    const time = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz, hour: "2-digit", minute: "2-digit",
    }).format(now);
    return `${jalali} • ساعت ${time}`;
  } catch {
    return "منطقه زمانی نامعتبر";
  }
}

export function SettingsTab({ onToast, onNavigate }: { onToast: ToastFn; onNavigate?: (t: string) => void }) {
  const [ai, setAi] = useState(2);
  const [defaults, setDefaults] = useState<Record<string, unknown>>({});
  const [timezone, setTimezone] = useState<string>(() => getAppTimezone() || DEFAULT_TIMEZONE);
  const [savedTimezone, setSavedTimezone] = useState<string>(timezone);
  const [savingTz, setSavingTz] = useState(false);
  useEffect(() => {
    // allSettled: each overview card loads independently.
    void (async () => {
      const [aiRes, defRes] = await Promise.allSettled([
        api.getCached<{ ok: true; level?: number }>("/api/settings/ai-data-level"),
        api.getCached<{ ok: true; defaults?: Record<string, unknown> }>("/api/settings/defaults"),
      ]);
      if (aiRes.status === "fulfilled") setAi(aiRes.value.level ?? 2);
      if (defRes.status === "fulfilled" && defRes.value.defaults) {
        setDefaults(defRes.value.defaults);
        const serverTz = defRes.value.defaults.timezone;
        if (typeof serverTz === "string" && serverTz) {
          setTimezone(serverTz);
          setSavedTimezone(serverTz);
          setAppTimezone(serverTz);
        }
      }
    })();
  }, []);

  async function saveAi(v: number) {
    setAi(v);
    try { await api.put("/api/settings/ai-data-level", { level: v }); onToast("سطح داده AI ذخیره شد"); }
    catch { onToast("خطا در ذخیره سطح AI", true); }
  }

  async function saveTimezone() {
    setSavingTz(true);
    // Apply locally first so every date in the app follows immediately,
    // then persist in ui_defaults.timezone (merged, never wiping defaults).
    setAppTimezone(timezone);
    try {
      const next = { ...defaults, timezone };
      const r = await api.put<{ ok: true; defaults?: Record<string, unknown> }>("/api/settings/defaults", next);
      if (r.defaults) setDefaults(r.defaults);
      else setDefaults(next);
      setSavedTimezone(timezone);
      onToast(`منطقه زمانی روی ${timezone} تنظیم شد`);
    } catch (err) {
      onToast(
        err instanceof Error
          ? `روی این دستگاه اعمال شد، ولی ذخیره سرور ناموفق بود: ${err.message}`
          : "ذخیره منطقه زمانی روی سرور ناموفق بود",
        true
      );
    } finally { setSavingTz(false); }
  }

  return <div className="space-y-4">
    <div><h2 className="text-base font-extrabold">⚙ تنظیمات</h2>
    <p className="text-xs text-zinc-400 mt-1 leading-6">تنظیمات هر بخش داخل خودش است؛ روی بخش بزن، بعد دکمه «تنظیمات این بخش» بالای همان صفحه را بزن. اینجا فقط انتخاب‌های سراسری و نمای کلی است.</p></div>

    {/* Timezone */}
    <div className="glass p-4 space-y-3">
      <SectionTitle>
        <span className="inline-flex items-center gap-1.5">
          <Globe2 className="w-4 h-4 text-sky-300" /> منطقه زمانی اپ
        </span>
      </SectionTitle>
      <p className="text-[11px] text-zinc-400 leading-5">
        «روز» همه ثبت‌ها و ساعت نمایش‌داده‌شده با این منطقه حساب می‌شود. پیش‌فرض تهران است؛
        اگر گوشی‌ات روی دبی است و می‌خواهی روز اپ با گوشی یکی باشد، دبی را انتخاب کن.
      </p>
      <label className="block text-[11px] text-zinc-400">منطقه زمانی
        <select className="input-base mt-1 min-h-11 text-sm" value={timezone}
          onChange={(e) => setTimezone(e.target.value)}>
          {!TIMEZONES.some((t) => t.value === timezone) && <option value={timezone}>{timezone}</option>}
          {TIMEZONES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      <div className="glass-row rounded-2xl p-3 text-xs leading-6">
        الان در <span dir="ltr" className="font-semibold">{timezone}</span>:{" "}
        <b><LiveClock intervalMs={30_000}>{(now) => tzPreview(timezone, now)}</LiveClock></b>
        {savedTimezone !== timezone && (
          <div className="text-amber-300 mt-1">هنوز ذخیره نشده؛ فعلی: <span dir="ltr">{savedTimezone}</span></div>
        )}
      </div>
      <button type="button" onClick={saveTimezone} disabled={savingTz || savedTimezone === timezone}
        className="w-full min-h-11 rounded-xl bg-sky-600 text-white text-sm font-bold disabled:opacity-50">
        {savingTz ? "در حال ذخیره..." : savedTimezone === timezone ? "منطقه زمانی ذخیره شده است" : "ذخیره منطقه زمانی"}
      </button>
    </div>

    {/* Central overview of sections */}
    <div className="space-y-2.5">
      <SectionTitle>بخش‌ها</SectionTitle>
      {SECTIONS.map(({ id, label, desc, Icon, grad }) =>
        <button key={id} type="button" onClick={() => onNavigate?.(id)}
          className={`glass w-full min-h-[76px] p-4 flex items-center gap-3 text-right bg-gradient-to-l ${grad}`}>
          <span className="shrink-0 w-12 h-12 rounded-2xl bg-white/10 border border-white/15 grid place-items-center"><Icon className="w-6 h-6" /></span>
          <span className="flex-1"><span className="block text-sm font-extrabold">{label}</span>
          <span className="block text-[11px] text-zinc-400 mt-0.5 leading-5">{desc}</span></span>
          <ChevronLeft className="w-5 h-5 text-zinc-400 shrink-0" />
        </button>)}
    </div>

    {/* AI data level */}
    <div className="glass p-4 space-y-3">
      <SectionTitle>
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-indigo-300" /> سطح داده AI (Gemini)
        </span>
      </SectionTitle>
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="سطح داده AI">
        {[1, 2, 3].map(v =>
          <button key={v} type="button" aria-pressed={ai === v} onClick={() => saveAi(v)}
            className={`min-h-12 rounded-2xl text-sm font-bold border ${ai === v ? (v === 3 ? "bg-rose-600 text-white border-rose-400" : "bg-indigo-600 text-white border-indigo-400") : "border-zinc-700 text-zinc-400"}`}>
            سطح {v}</button>)}
      </div>
      <p className="text-[11px] text-zinc-400 leading-5">
        پیش‌فرض سطح ۲ است: فقط برچسب و آمار، نه متن خام. سطح ۳ متن کامل می‌فرستد و قبل از هر تحلیل،
        در بخش گزارش‌ها پیش‌نمایش و تأیید می‌خواهد.
      </p>
    </div>

    <div className="glass p-4 space-y-1">
      <SectionTitle>نسخه برنامه</SectionTitle>
      <p className="text-xs text-zinc-300 leading-6">
        نسخه فعلی: <b dir="ltr" className="tabular-nums">V{APP_VERSION}</b> (مرتب‌سازی و خلوت‌سازی)
        {" • "}نسخه قبلی: <span dir="ltr" className="tabular-nums">V{PREVIOUS_APP_VERSION}</span> (برنامه هفتگی باشگاه)
      </p>
    </div>

    <CheckinReminderSettings onToast={onToast} />

    {/* Backup (moved from گزارش‌ها) */}
    <BackupPanel onToast={onToast} />
  </div>;
}
