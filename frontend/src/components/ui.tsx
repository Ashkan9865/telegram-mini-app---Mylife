import React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { haptic } from "../lib/telegram";
import {
  JALALI_MONTHS, addDaysIso, isoToJalali, jalaliMonthDays, jalaliMonthLength, jalaliParts, jalaliToGregorian, jalaliToIso, toLocalDateString,
} from "../lib/format";

// Shared UI primitives. Touch targets >= 44px, helper text >= 11px,
// every field gets a persistent label (placeholder is only an example).

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 mb-2.5">
      <h2 className="text-sm font-semibold text-zinc-100">{children}</h2>
      {action}
    </div>
  );
}

/**
 * Isolated live clock: only this tiny subtree re-renders on each tick,
 * never the whole tab/form around it. Children receive the current Date.
 */
export function LiveClock({
  intervalMs = 1000,
  children,
}: {
  intervalMs?: number;
  children: (now: Date) => React.ReactNode;
}) {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return <>{children(now)}</>;
}

/** Persistent field label + optional hint, wrapping any control. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-zinc-300">{label}</span>
      {children}
      {hint && <span className="block text-[11px] leading-5 text-zinc-400">{hint}</span>}
    </label>
  );
}

/**
 * 1–5 score picker. `value` may be null (nothing selected yet — no fake
 * defaults). Tapping the selected value again clears it when `onClear`
 * is provided. `required` only affects the label marker; the form owns
 * validation / explicit skip.
 */
export function ScorePicker({
  label,
  value,
  onChange,
  onClear,
  required = false,
  color = "indigo",
}: {
  label: string;
  value: number | null;
  onChange: (v: number) => void;
  onClear?: () => void;
  required?: boolean;
  color?: "indigo" | "emerald" | "amber" | "rose" | "sky";
}) {
  const activeClass: Record<string, string> = {
    indigo: "bg-indigo-600 text-white border-indigo-400",
    emerald: "bg-emerald-600 text-white border-emerald-400",
    amber: "bg-amber-600 text-white border-amber-400",
    rose: "bg-rose-600 text-white border-rose-400",
    sky: "bg-sky-600 text-white border-sky-400",
  };

  return (
    <div className="space-y-1.5" role="group" aria-label={label}>
      <div className="flex items-center justify-between text-xs text-zinc-300">
        <span>
          {label}
          {required && <span className="text-rose-400"> *</span>}
        </span>
        <span className="tabular-nums font-medium text-zinc-200">
          {value === null ? "انتخاب نشده" : `${value} / 5`}
        </span>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={value === n}
            aria-label={`${label}: ${n} از ۵`}
            onClick={() => {
              haptic("select");
              if (value === n && onClear) onClear();
              else onChange(n);
            }}
            className={`min-h-11 rounded-xl text-sm font-semibold border tabular-nums transition ${
              value === n
                ? activeClass[color]
                : "bg-zinc-950/70 text-zinc-300 border-zinc-700/80 hover:border-zinc-500"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChipMultiSelect({
  label,
  options,
  selected,
  onToggle,
  justify = "start",
}: {
  label?: string;
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (value: string) => void;
  /** "between" spreads chips edge-to-edge (justify-aligned rows). */
  justify?: "start" | "center" | "between";
}) {
  const justifyClass =
    justify === "between" ? "justify-between" : justify === "center" ? "justify-center" : "justify-start";
  return (
    <div className="space-y-1.5">
      {label && <div className="text-xs font-medium text-zinc-300">{label}</div>}
      <div className={`flex flex-wrap gap-1.5 ${justifyClass}`}>
        {options.map((opt) => {
          const active = selected.includes(opt.value);
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                haptic("select");
                onToggle(opt.value);
              }}
              className={`min-h-11 px-3.5 rounded-xl text-xs font-medium border transition ${
                active
                  ? "bg-indigo-600/30 border-indigo-400 text-indigo-100"
                  : "bg-zinc-950/60 border-zinc-700/80 text-zinc-300"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Compact suggestion input (V1.2.3): preset chips never sit on the form
 * permanently, but they DO appear small, right under the field, as soon
 * as it is focused — even while still empty (e.g. post-sleep «آرام» is
 * tappable without first typing «آ»). Typing filters them; blur hides
 * them. Typing a custom value always works: in multi-value fields
 * (`onAddCustom`) a typed value that is not in the list gets an
 * «افزودن …» button, and the list stays open after each pick so several
 * values can be added in a row. If the current value exactly matches a
 * preset, refocusing shows the other presets to browse/switch.
 */
export function SuggestionInput({
  value,
  onChange,
  suggestions,
  placeholder,
  ariaLabel,
  onAddCustom,
}: {
  value: string;
  onChange: (v: string) => void;
  suggestions: { value: string; label?: string }[];
  placeholder?: string;
  ariaLabel?: string;
  /** Multi-value fields: adds the typed custom value to the selection. */
  onAddCustom?: (v: string) => void;
  /**
   * @deprecated V1.2.3: suggestions now show on focus even when empty,
   * app-wide. Accepted (and ignored) so older call sites keep compiling.
   */
  onlyWhileTyping?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const norm = (t: string) =>
    t.trim().toLowerCase().replace(/\u064a/g, "\u06cc").replace(/\u0643/g, "\u06a9").replace(/[\u200c\s]+/g, " ");
  const q = norm(value);
  const exact = suggestions.some((x) => norm(x.value) === q && q !== "");
  const inList = q !== "" && suggestions.some(
    (x) => norm(x.value) === q || norm(x.label || x.value) === q
  );
  const visible = suggestions
    .filter((x) => norm(x.value) !== q)
    .filter((x) => q === "" || exact || norm(x.label || x.value).includes(q) || norm(x.value).includes(q))
    .slice(0, 12);
  const showCustomAdd = Boolean(onAddCustom) && value.trim() !== "" && !inList;
  return (
    <div>
      <input
        className="input-base"
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      />
      {open && (visible.length > 0 || showCustomAdd) && (
        <div className="flex flex-wrap gap-1.5 pt-1.5" role="listbox" aria-label={ariaLabel}>
          {visible.map((x) => (
            <button
              key={x.value}
              type="button"
              role="option"
              aria-selected={value === x.value}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                haptic("select");
                onChange(x.value);
                // Multi-value: stay open (still focused) for the next pick.
                if (!onAddCustom) setOpen(false);
              }}
              className="min-h-11 px-3 rounded-full text-xs font-medium border border-indigo-500/40 bg-indigo-600/15 text-indigo-100"
            >
              {x.label || x.value}
            </button>
          ))}
          {showCustomAdd && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { haptic("select"); onAddCustom!(value.trim()); }}
              className="min-h-11 px-3 rounded-full text-xs font-semibold border border-dashed border-indigo-400/70 bg-indigo-600/25 text-indigo-50"
            >
              افزودن «{value.trim()}»
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Shamsi date picker (phase 17): quick «امروز/فردا/پس‌فردا» plus
 * day/month/year selects in Jalali. Value in/out stays Gregorian ISO
 * (local_date storage); the native Gregorian date input is never shown.
 */
export function JalaliDateField({ value, onChange, ariaLabel = "تاریخ شمسی" }: {
  value: string; onChange: (iso: string) => void; ariaLabel?: string;
}) {
  const today = toLocalDateString();
  const j = isoToJalali(value) ?? isoToJalali(today)!;
  const faNum = (n: number) => n.toLocaleString("fa-IR", { useGrouping: false });
  const quick: [string, string][] = [
    ["امروز", today],
    ["فردا", addDaysIso(today, 1)],
    ["پس‌فردا", addDaysIso(today, 2)],
  ];
  const set = (jy: number, jm: number, jd: number) => {
    const day = Math.min(jd, jalaliMonthDays(jy, jm));
    onChange(jalaliToIso(jy, jm, day));
  };
  const years = [j.jy - 1, j.jy, j.jy + 1, j.jy + 2].filter((y, i, a) => a.indexOf(y) === i);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={ariaLabel}>
        {quick.map(([label, iso]) => (
          <button key={label} type="button" aria-pressed={value === iso}
            onClick={() => { haptic("select"); onChange(iso); }}
            className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${value === iso ? "bg-indigo-600 text-white border-indigo-400" : "border-zinc-700 text-zinc-200"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <select aria-label="روز شمسی" className="input-base text-sm" value={j.jd}
          onChange={(e) => set(j.jy, j.jm, Number(e.target.value))}>
          {Array.from({ length: jalaliMonthDays(j.jy, j.jm) }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>{faNum(d)}</option>
          ))}
        </select>
        <select aria-label="ماه شمسی" className="input-base text-sm" value={j.jm}
          onChange={(e) => set(j.jy, Number(e.target.value), j.jd)}>
          {JALALI_MONTHS.map((name, i) => (
            <option key={name} value={i + 1}>{name}</option>
          ))}
        </select>
        <select aria-label="سال شمسی" className="input-base text-sm" value={j.jy}
          onChange={(e) => set(Number(e.target.value), j.jm, j.jd)}>
          {years.map((y) => (
            <option key={y} value={y}>{faNum(y)}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** Two/three-way switch for separate questionnaires (قبل/بعد …). */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  color = "indigo",
}: {
  label?: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  color?: "indigo" | "amber" | "sky" | "emerald";
}) {
  const activeClass: Record<string, string> = {
    indigo: "bg-indigo-600 text-white",
    amber: "bg-amber-600 text-white",
    sky: "bg-sky-600 text-white",
    emerald: "bg-emerald-600 text-white",
  };
  return (
    <div className="space-y-1.5">
      {label && <div className="text-xs font-medium text-zinc-300">{label}</div>}
      <div
        className="grid gap-1.5 card p-1.5"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
        role="tablist"
        aria-label={label}
      >
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={value === opt.value}
            onClick={() => {
              haptic("select");
              onChange(opt.value);
            }}
            className={`min-h-11 rounded-xl text-sm font-semibold transition ${
              value === opt.value ? activeClass[color] : "text-zinc-300"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SubmitButton({
  children,
  loading,
  disabled,
  onClick,
  variant = "primary",
  className = "",
  type = "button",
}: {
  children: React.ReactNode;
  loading?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  variant?: "primary" | "success" | "danger" | "secondary" | "warning" | "sky";
  className?: string;
  type?: "button" | "submit";
}) {
  const styles: Record<string, string> = {
    primary: "bg-indigo-600 hover:bg-indigo-500 text-white",
    success: "bg-emerald-600 hover:bg-emerald-500 text-white",
    danger: "bg-rose-600 hover:bg-rose-500 text-white",
    warning: "bg-amber-600 hover:bg-amber-500 text-white",
    sky: "bg-sky-600 hover:bg-sky-500 text-white",
    secondary: "bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700",
  };
  return (
    <button
      type={type}
      disabled={loading || disabled}
      onClick={onClick}
      className={`w-full min-h-12 py-2.5 px-3 rounded-xl text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] ${styles[variant]} ${className}`}
    >
      {loading ? "در حال انجام..." : children}
    </button>
  );
}

/** Small «پیش‌نویس ذخیره شد» indicator driven by useFormDraft's handle. */
export function DraftIndicator({ dirty, restored }: { dirty?: boolean; restored?: boolean }) {
  if (!dirty && !restored) return null;
  return (
    <p className="text-[11px] text-zinc-400" role="status">
      {dirty ? "✎ پیش‌نویس ذخیره شد — با بستن اپ هم می‌ماند" : "✎ پیش‌نویس قبلی بازیابی شد"}
    </p>
  );
}

export function Skeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`} aria-busy="true" aria-label="در حال بارگذاری">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton h-14 rounded-2xl" />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="card p-5 text-center space-y-2">
      <div className="text-sm font-semibold text-zinc-200">{title}</div>
      {hint && <p className="text-xs leading-6 text-zinc-400">{hint}</p>}
      {action}
    </div>
  );
}

/** Per-card error with retry — one failed request never blanks the tab. */
export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="card p-4 text-center space-y-2.5 border-rose-500/40">
      <p className="text-xs leading-6 text-rose-200">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 px-5 rounded-xl bg-rose-600/25 border border-rose-500/50 text-rose-100 text-sm font-semibold"
      >
        تلاش دوباره
      </button>
    </div>
  );
}

/**
 * Bottom sheet (phase 15 fix): rendered through a portal to <body> and
 * sized to the *visual* viewport.
 *
 * Why: `main` carries a transform animation, which makes it the
 * containing block for fixed descendants — sheets (and the Today FAB)
 * were positioned relative to the whole page, so the quick-add sheet
 * opened at the page bottom ("+ doesn't work", FAB only visible after
 * scrolling to the end) and the exit sheet sat behind the keyboard.
 * The portal escapes that; visualViewport tracking keeps the sheet
 * above the on-screen keyboard in the Telegram webview, and the
 * focused field is scrolled into view inside the sheet.
 */
export function BottomSheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = React.useState<{ height: number; top: number } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const vv = window.visualViewport;
    const update = () => {
      if (vv) setViewport({ height: vv.height, top: vv.offsetTop });
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      setViewport(null);
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="fixed left-0 right-0 z-50 bg-black/70 backdrop-blur-sm flex items-end justify-center"
      style={
        viewport
          ? { top: viewport.top, height: viewport.height }
          : { top: 0, height: "100dvh" }
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        dir="rtl"
        className="w-full max-w-lg bg-zinc-900 border-t border-zinc-700 rounded-t-3xl max-h-full flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-2 border-b border-zinc-800 shrink-0">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="min-w-11 min-h-11 grid place-items-center rounded-xl bg-zinc-800 text-zinc-200"
            aria-label="بستن"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div
          ref={scrollRef}
          className="p-4 overflow-y-auto space-y-3 safe-bottom"
          onFocus={(e) => {
            const el = e.target as HTMLElement;
            if (!/INPUT|TEXTAREA|SELECT/.test(el.tagName)) return;
            // Wait for the keyboard/viewport resize, then reveal the field.
            window.setTimeout(
              () => el.scrollIntoView({ block: "center", behavior: "smooth" }),
              250
            );
          }}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}


/** Jalali date (+ optional time) picker. Value in/out stays Gregorian
 *  YYYY-MM-DD or YYYY-MM-DDTHH:mm so storage never changes. */
export function JalaliDateInput({ value, onChange, withTime = false, ariaLabel }: {
  value: string; onChange: (v: string) => void; withTime?: boolean; ariaLabel?: string;
}) {
  const datePart = value ? value.slice(0, 10) : "";
  const timePart = withTime && value.includes("T") ? value.slice(11, 16) : "12:00";
  const jp = jalaliParts(datePart || undefined);
  const years = [jp.y - 1, jp.y, jp.y + 1];
  const emit = (y: number, m: number, d: number, t = timePart) => {
    const g = jalaliToGregorian(y, m, Math.min(d, jalaliMonthLength(y, m)));
    onChange(withTime ? `${g}T${t}` : g);
  };
  const sel = "input-base text-center tabular-nums min-w-0";
  return (
    <div className="space-y-1.5" role="group" aria-label={ariaLabel || "تاریخ شمسی"}>
      <div className="grid grid-cols-3 gap-1.5">
        <select aria-label="روز شمسی" className={sel} value={jp.d} onChange={(e) => emit(jp.y, jp.m, Number(e.target.value))}>
          {Array.from({ length: jalaliMonthLength(jp.y, jp.m) }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select aria-label="ماه شمسی" className={sel} value={jp.m} onChange={(e) => emit(jp.y, Number(e.target.value), jp.d)}>
          {JALALI_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
        </select>
        <select aria-label="سال شمسی" className={sel} value={jp.y} onChange={(e) => emit(Number(e.target.value), jp.m, jp.d)}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      {withTime && (
        <input type="time" dir="ltr" aria-label="ساعت" className="input-base tabular-nums w-full" value={timePart}
          onChange={(e) => emit(jp.y, jp.m, jp.d, e.target.value || "12:00")} />
      )}
    </div>
  );
}

/** 0–10 slider, null = not answered (never a fake default). */
export function Slider10({ label, value, onChange, lowLabel, highLabel, min = 0 }: {
  label: string; value: number | null; onChange: (v: number | null) => void; lowLabel?: string; highLabel?: string;
  /** Sleep journal scores are 1-10 (min=1); food scores stay 0-10. */
  min?: 0 | 1;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs text-zinc-300">
        <span>{label}</span>
        <span className="tabular-nums font-semibold">{value === null ? "ثبت نشده" : `${value} از ۱۰`}</span>
      </div>
      <input type="range" min={min} max={10} step={1} dir="ltr" aria-label={label}
        className="w-full accent-indigo-500 min-h-11" value={value ?? (min === 1 ? 5 : 5)}
        onChange={(e) => onChange(Number(e.target.value))} />
      <div className="flex justify-between text-[11px] text-zinc-400">
        <span>{highLabel || "۱۰"}</span>
        {value !== null && <button type="button" onClick={() => onChange(null)} className="min-h-11 px-2 text-zinc-300 font-semibold">پاک‌کردن</button>}
        <span>{lowLabel || (min === 1 ? "۱" : "۰")}</span>
      </div>
    </div>
  );
}

/**
 * Multi-value typing input (V1.2.3): compact suggestions appear on focus
 * even while empty, filter as you type, and vanish on blur; a typed
 * value outside the list gets an «افزودن …» button. Selected values stay
 * visible as removable chips (those are the selection, not suggestions).
 */
export function TypingMultiInput({ label, selected, onChange, suggestions, placeholder }: {
  label: string; selected: string[]; onChange: (v: string[]) => void;
  suggestions: string[]; placeholder?: string;
}) {
  const [draft, setDraft] = React.useState("");
  const add = (raw: string) => {
    const v = raw.trim();
    if (v && !selected.includes(v)) onChange([...selected, v]);
    setDraft("");
  };
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-zinc-300">{label}</div>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((v) => (
            <button key={v} type="button" aria-label={`حذف ${v}`} onClick={() => onChange(selected.filter((x) => x !== v))}
              className="min-h-11 px-3.5 rounded-xl text-xs font-medium border bg-indigo-600/30 border-indigo-400 text-indigo-100 inline-flex items-center gap-1">
              {v} <X className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
      )}
      <SuggestionInput ariaLabel={label} placeholder={placeholder || "تایپ کن"} value={draft}
        onAddCustom={add}
        onChange={(v) => { if (suggestions.includes(v)) add(v); else setDraft(v); }}
        suggestions={suggestions.filter((s) => !selected.includes(s)).map((s) => ({ value: s }))} />
    </div>
  );
}
