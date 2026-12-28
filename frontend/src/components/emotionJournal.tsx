import React, { useCallback, useEffect, useState } from "react";
import { Heart, Pencil, Trash2, X } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { formatDateShort, formatTime } from "../lib/format";
import { haptic } from "../lib/telegram";
import { ChipMultiSelect, EmptyState, Field, ScorePicker, SectionTitle, SubmitButton } from "./ui";
import type { Toast } from "./healthPanels";

/**
 * Emotional journal (phase 15) — separate from the trading journal.
 * Quick log: one tap on mood, optional tags, optional text. Used in
 * سلامت (full panel with recent entries) and in Today's quick sheet
 * (compact: form only).
 */
export interface EmotionEntry {
  id: number;
  local_date: string;
  timestamp: string;
  mood_score: number | null;
  emotion_tags: string[];
  body: string;
}

const EMOTION_TAGS = [
  "آرام", "خوشحال", "امیدوار", "خسته", "کلافه", "مضطرب",
  "غمگین", "عصبانی", "بی‌حوصله", "پرانرژی", "تنها", "شکرگزار",
];
const MOOD_LABEL: Record<number, string> = {
  1: "خیلی بد", 2: "بد", 3: "معمولی", 4: "خوب", 5: "عالی",
};

export function EmotionJournalPanel({
  onToast,
  compact = false,
  onSaved,
}: {
  onToast: Toast;
  compact?: boolean;
  onSaved?: () => void;
}) {
  const [entries, setEntries] = useState<EmotionEntry[]>([]);
  const [loading, setLoading] = useState(!compact);
  const [mood, setMood] = useState<number | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<EmotionEntry | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ ok: true; items: EmotionEntry[] }>("/api/emotion-journal?limit=14");
      setEntries(r.items ?? []);
    } catch {
      // Panel stays usable for writing even if history fails to load.
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { if (!compact) void load(); }, [compact, load]);

  const canSave = mood !== null || tags.length > 0 || body.trim() !== "";

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      const payload = { mood_score: mood, emotion_tags: tags, body: body.trim() };
      const res = editing
        ? await api.patch(`/api/emotion-journal/${editing.id}`, payload)
        : await api.post("/api/emotion-journal", payload);
      haptic("success");
      onToast(wasQueued(res) ? "آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند"
        : editing ? "ژورنال احساسی ویرایش شد" : "احساست ثبت شد 💗");
      setMood(null); setTags([]); setBody(""); setEditing(null);
      if (!compact) await load();
      onSaved?.();
    } catch (e) {
      haptic("error");
      onToast(e instanceof Error ? e.message : "خطا در ثبت ژورنال احساسی", true);
    } finally {
      setSaving(false);
    }
  }

  function startEdit(entry: EmotionEntry) {
    setEditing(entry);
    setMood(entry.mood_score);
    setTags(entry.emotion_tags ?? []);
    setBody(entry.body ?? "");
  }

  async function remove(entry: EmotionEntry) {
    setEntries((p) => p.filter((x) => x.id !== entry.id));
    if (editing?.id === entry.id) { setEditing(null); setMood(null); setTags([]); setBody(""); }
    try {
      await api.del(`/api/emotion-journal/${entry.id}`);
      haptic("light");
      onToast("ثبت احساسی حذف شد", false, async () => {
        try { await api.post(`/api/restore/emotion/${entry.id}`); await load(); }
        catch (e) { onToast(e instanceof Error ? e.message : "بازگردانی نشد", true); }
      });
    } catch (e) {
      setEntries((p) => [entry, ...p]);
      onToast(e instanceof Error ? e.message : "خطا در حذف", true);
    }
  }

  return (
    <div className={compact ? "space-y-3" : "card p-4 space-y-3"}>
      {!compact && (
        <SectionTitle>
          <span className="inline-flex items-center gap-1.5">
            <Heart className="w-4 h-4 text-indigo-300" /> ژورنال احساسی
          </span>
        </SectionTitle>
      )}
      <p className="text-[11px] text-zinc-400 leading-5">
        جدا از ژورنال ترید؛ حس امروزت را همین‌جا ثبت کن، حتی با یک لمس.
      </p>
      <ScorePicker
        label={mood ? `حال کلی: ${MOOD_LABEL[mood]}` : "حال کلی الان چطوره؟"}
        value={mood}
        onChange={setMood}
        onClear={() => setMood(null)}
      />
      <ChipMultiSelect
        label="برچسب حس (اختیاری)"
        options={EMOTION_TAGS.map((t) => ({ value: t, label: t }))}
        selected={tags}
        onToggle={(t) => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}
        justify="between"
      />
      <Field label="نوشتن آزاد (اختیاری)">
        <textarea
          className="input-base min-h-20"
          placeholder="هرچه توی دلت هست…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
      <SubmitButton loading={saving} disabled={!canSave} onClick={save}>
        {editing ? "ذخیره ویرایش" : "ثبت احساس"}
      </SubmitButton>
      {editing && (
        <button
          type="button"
          onClick={() => { setEditing(null); setMood(null); setTags([]); setBody(""); }}
          className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1"
        >
          <X className="w-4 h-4" /> لغو ویرایش
        </button>
      )}

      {!compact && (
        loading ? <div className="skeleton h-14 rounded-2xl" />
        : entries.length === 0 ? (
          <EmptyState title="هنوز ثبت احساسی نداری" hint="اولین ثبت را با یک لمس روی حال کلی انجام بده." />
        ) : (
          <div className="space-y-1.5 border-t border-zinc-800 pt-3">
            <div className="text-xs font-semibold text-zinc-300">آخرین ثبت‌ها</div>
            {entries.map((entry) => (
              <div key={entry.id} className="glass-row rounded-2xl px-3 py-2 flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold">
                    {entry.mood_score ? `${MOOD_LABEL[entry.mood_score]} (${entry.mood_score}/۵)` : "بدون نمره حال"}
                    <span className="text-zinc-400 font-normal">
                      {" "}• {formatDateShort(entry.local_date)} • {formatTime(entry.timestamp)}
                    </span>
                  </div>
                  {(entry.emotion_tags?.length ?? 0) > 0 && (
                    <div className="text-[11px] text-indigo-200 mt-0.5">{entry.emotion_tags.join("، ")}</div>
                  )}
                  {entry.body && <p className="text-xs text-zinc-300 leading-6 mt-0.5 whitespace-pre-wrap">{entry.body}</p>}
                </div>
                <button type="button" aria-label="ویرایش ثبت احساسی" onClick={() => startEdit(entry)}
                  className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center gap-1 text-xs font-semibold">
                  <Pencil className="w-4 h-4" />
                </button>
                <button type="button" aria-label="حذف ثبت احساسی" onClick={() => remove(entry)}
                  className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center gap-1 text-xs font-semibold">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )
      )}
    </div>
  );
}
