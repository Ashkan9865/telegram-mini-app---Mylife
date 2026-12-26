import React, { useCallback, useEffect, useState } from "react";
import { Dumbbell, CandlestickChart, Wallet, MoonStar, CalendarCheck2, ChevronLeft, Globe2, CloudUpload, Sparkles } from "lucide-react";
import { api } from "../lib/api";
import { DEFAULT_TIMEZONE, backupStatusFa, destinationFa, formatDateShort, formatTime, getAppTimezone, setAppTimezone } from "../lib/format";
import { LiveClock, SectionTitle } from "../components/ui";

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
  { id: "gym", label: "باشگاه", desc: "حرکات Push/Pull/Legs، ست و تکرار، مکمل و قرص", Icon: Dumbbell, grad: "from-rose-500/30 to-rose-500/5 border-rose-500/40" },
  { id: "trading", label: "ترید", desc: "کوین‌ها، صرافی، تایم‌فریم، استراتژی، سرمایه اولیه، ریسک ثابت، کارمزد، اهرم و R:R", Icon: CandlestickChart, grad: "from-indigo-500/30 to-indigo-500/5 border-indigo-500/40" },
  { id: "finance", label: "مالی", desc: "دسته‌های جدا خرج، درآمد و پس‌انداز", Icon: Wallet, grad: "from-emerald-500/30 to-emerald-500/5 border-emerald-500/40" },
  { id: "checkin", label: "خواب و غذا", desc: "منطقه زمانی چک‌این‌های خواب و غذا", Icon: MoonStar, grad: "from-sky-500/30 to-sky-500/5 border-sky-500/40" },
  { id: "today", label: "امروز و فعالیت", desc: "پیش‌تنظیم فعالیت روز و قرص‌ها", Icon: CalendarCheck2, grad: "from-amber-500/30 to-amber-500/5 border-amber-500/40" },
];

interface BackupStatus {
  source: "status" | "history";
  status?: string;
  startedAt?: string;
  finishedAt?: string;
  lastSuccessAt?: string;
  gdriveConfigured?: boolean;
  r2Configured?: boolean;
  gdriveStatus?: string;
  tablesCount?: number;
  errorMessage?: string;
}

const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");

/** Live preview of a candidate timezone, independent of the saved one. */
function tzPreview(tz: string, now: Date): string {
  try {
    const jalali = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric",
    }).format(now);
    const greg = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, day: "numeric", month: "short", year: "numeric",
    }).format(now);
    const time = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz, hour: "2-digit", minute: "2-digit",
    }).format(now);
    return `${jalali} • ${greg} • ساعت ${time}`;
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
  const [backup, setBackup] = useState<BackupStatus | null>(null);
  const [backupUnavailable, setBackupUnavailable] = useState(false);

  const loadBackup = useCallback(async () => {
    // Prefer the dedicated status endpoint; degrade to backup history.
    try {
      const r = await api.get<Record<string, unknown>>("/api/backups/status");
      // Real contract: { last_run, last_success, destinations:{r2,gdrive},
      // tables_included:[...], tables_excluded:[...] }
      const last = (r.last_run ?? null) as Record<string, unknown> | null;
      const lastOk = (r.last_success ?? null) as Record<string, unknown> | null;
      const dest = (r.destinations ?? {}) as Record<string, unknown>;
      const tables = r.tables_included;
      setBackup({
        source: "status",
        status: last ? String(last.status ?? "") : "",
        startedAt: last?.started_at as string | undefined,
        finishedAt: last?.finished_at as string | undefined,
        lastSuccessAt: (lastOk?.finished_at ?? lastOk?.started_at) as string | undefined,
        gdriveConfigured: typeof dest.gdrive === "boolean" ? dest.gdrive : undefined,
        r2Configured: typeof dest.r2 === "boolean" ? dest.r2 : undefined,
        gdriveStatus: last?.gdrive_status as string | undefined,
        tablesCount: Array.isArray(tables) ? tables.length
          : typeof tables === "number" ? tables : undefined,
        errorMessage: last?.error_message as string | undefined,
      });
      setBackupUnavailable(false);
      return;
    } catch { /* fall through to history */ }
    try {
      const r = await api.get<{ ok: true; items: Record<string, unknown>[] }>("/api/backups");
      const last = r.items?.[0];
      if (last) {
        setBackup({
          source: "history",
          status: String(last.status ?? ""),
          startedAt: last.started_at as string | undefined,
          gdriveStatus: last.gdrive_status as string | undefined,
          r2Configured: Boolean(last.r2_prefix),
          errorMessage: last.error_message as string | undefined,
        });
        setBackupUnavailable(false);
      } else {
        setBackup(null);
        setBackupUnavailable(false);
      }
    } catch {
      setBackup(null);
      setBackupUnavailable(true);
    }
  }, []);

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
    void loadBackup();
  }, [loadBackup]);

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

  const backupOk = backup?.status === "ok";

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
        در بخش گزارش AI پیش‌نمایش و تأیید می‌خواهد.
      </p>
    </div>

    {/* Backup status */}
    <div className="glass p-4 space-y-3">
      <SectionTitle
        action={
          <button type="button" onClick={loadBackup}
            className="min-h-11 px-3.5 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200">
            تازه‌سازی
          </button>
        }
      >
        <span className="inline-flex items-center gap-1.5">
          <CloudUpload className="w-4 h-4 text-sky-300" /> وضعیت بکاپ
        </span>
      </SectionTitle>
      {backupUnavailable ? (
        <p className="text-xs text-zinc-400 leading-6">
          وضعیت بکاپ الان در دسترس نیست (نه endpoint وضعیت جواب داد، نه تاریخچه بکاپ).
          اجرای دستی و تاریخچه کامل در بخش گزارش AI است.
        </p>
      ) : !backup ? (
        <p className="text-xs text-zinc-400 leading-6">هنوز بکاپی اجرا نشده است.</p>
      ) : (
        <div className="space-y-1.5 text-xs leading-6">
          {!backup.startedAt && <p className="text-zinc-400">هنوز بکاپی اجرا نشده است.</p>}
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-400">آخرین اجرا</span>
            <b className="tabular-nums">{dtLabel(backup.finishedAt ?? backup.startedAt)}</b>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-400">وضعیت</span>
            <span className={`px-2 py-1 rounded-md text-[11px] font-bold ${
              backupOk ? "bg-emerald-500/20 text-emerald-300"
                : backup.status === "partial" ? "bg-amber-500/20 text-amber-300"
                : "bg-rose-500/20 text-rose-300"
            }`}>{backupStatusFa(backup.status)}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-400">Google Drive</span>
            <span>{backup.gdriveConfigured !== undefined
              ? destinationFa(backup.gdriveConfigured)
              : backupStatusFa(backup.gdriveStatus)}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-400">R2</span>
            <span>{destinationFa(backup.r2Configured)}</span>
          </div>
          {backup.lastSuccessAt && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">آخرین بکاپ موفق</span>
              <b className="tabular-nums">{dtLabel(backup.lastSuccessAt)}</b>
            </div>
          )}
          {typeof backup.tablesCount === "number" && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">جدول‌های بکاپ‌گرفته</span>
              <span className="tabular-nums">{backup.tablesCount}</span>
            </div>
          )}
          {backup.errorMessage && <p className="text-rose-300">{backup.errorMessage}</p>}
          <p className="text-[11px] text-zinc-400">
            {backup.source === "status" ? "منبع: endpoint وضعیت بکاپ" : "منبع: تاریخچه اجراهای بکاپ"}
            {" • "}اجرای دستی در بخش گزارش AI.
          </p>
        </div>
      )}
    </div>
  </div>;
}
