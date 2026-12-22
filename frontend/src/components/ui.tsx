import React from "react";
import { X } from "lucide-react";
import { haptic } from "../lib/telegram";

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between mb-2.5">
      <h2 className="text-sm font-semibold text-zinc-200">{children}</h2>
      {action}
    </div>
  );
}

export function ScorePicker({
  label,
  value,
  onChange,
  color = "indigo",
}: {
  label: string;
  value: number | null;
  onChange: (v: number) => void;
  color?: "indigo" | "emerald" | "amber" | "rose" | "sky";
}) {
  const activeClass: Record<string, string> = {
    indigo: "bg-indigo-600 text-white border-indigo-500",
    emerald: "bg-emerald-600 text-white border-emerald-500",
    amber: "bg-amber-600 text-white border-amber-500",
    rose: "bg-rose-600 text-white border-rose-500",
    sky: "bg-sky-600 text-white border-sky-500",
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span>{label}</span>
        <span className="tabular-nums font-medium text-zinc-300">{value ?? "—"} / 5</span>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => {
              haptic("select");
              onChange(n);
            }}
            className={`py-2 rounded-xl text-xs font-semibold border tabular-nums transition ${
              value === n
                ? activeClass[color]
                : "bg-zinc-950/70 text-zinc-400 border-zinc-800 hover:border-zinc-700"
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
  options,
  selected,
  onToggle,
}: {
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const active = selected.includes(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => {
              haptic("select");
              onToggle(opt.value);
            }}
            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition ${
              active
                ? "bg-indigo-600/25 border-indigo-500 text-indigo-200"
                : "bg-zinc-950/60 border-zinc-800 text-zinc-400"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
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
    secondary: "bg-zinc-800 hover:bg-zinc-700 text-zinc-100",
  };
  return (
    <button
      type={type}
      disabled={loading || disabled}
      onClick={onClick}
      className={`w-full py-2.5 px-3 rounded-xl text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] ${styles[variant]} ${className}`}
    >
      {loading ? "در حال انجام..." : children}
    </button>
  );
}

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
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end justify-center">
      <div className="w-full max-w-lg bg-zinc-900 border-t border-zinc-800 rounded-t-3xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-800 text-zinc-300"
            aria-label="بستن"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 overflow-y-auto space-y-3 safe-bottom">{children}</div>
      </div>
    </div>
  );
}
