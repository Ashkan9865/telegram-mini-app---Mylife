-- V1.1.8 Sleep Journal. Run once only, after 0011, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0012_v1_1_8_sleep_journal.sql
-- Additive only: every new column is nullable or defaults to ''/'[]', so
-- existing sleep_logs rows keep their exact values (missing = not
-- recorded, never zero). Legacy 1-5 scores and caffeine/screen booleans
-- stay untouched. ALTER TABLE ADD COLUMN is not idempotent in SQLite;
-- do not re-run (check schema_migrations first).

-- Session timestamps (UTC ISO) + the timezone the entry was made in.
ALTER TABLE sleep_logs ADD COLUMN bedtime_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN sleep_onset_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN wake_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN out_of_bed_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN sleep_timezone TEXT;

-- Quality 1-10, separate dimensions (post_sleep).
ALTER TABLE sleep_logs ADD COLUMN quality_overall_score INTEGER CHECK(quality_overall_score IS NULL OR quality_overall_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN quality_satisfaction_score INTEGER CHECK(quality_satisfaction_score IS NULL OR quality_satisfaction_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN restfulness_score INTEGER CHECK(restfulness_score IS NULL OR restfulness_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN morning_energy_score INTEGER CHECK(morning_energy_score IS NULL OR morning_energy_score BETWEEN 1 AND 10);

-- Morning condition 1-10 (post_sleep).
ALTER TABLE sleep_logs ADD COLUMN morning_sleepiness_score INTEGER CHECK(morning_sleepiness_score IS NULL OR morning_sleepiness_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN physical_fatigue_score INTEGER CHECK(physical_fatigue_score IS NULL OR physical_fatigue_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN mental_fatigue_score INTEGER CHECK(mental_fatigue_score IS NULL OR mental_fatigue_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN concentration_score INTEGER CHECK(concentration_score IS NULL OR concentration_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN morning_mood_score INTEGER CHECK(morning_mood_score IS NULL OR morning_mood_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN motivation_score INTEGER CHECK(motivation_score IS NULL OR motivation_score BETWEEN 1 AND 10);

-- Evening factors (pre_sleep, or post_sleep recall). Explicit 0 = none.
ALTER TABLE sleep_logs ADD COLUMN caffeine_mg REAL CHECK(caffeine_mg IS NULL OR caffeine_mg >= 0);
ALTER TABLE sleep_logs ADD COLUMN caffeine_last_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN alcohol_units REAL CHECK(alcohol_units IS NULL OR alcohol_units >= 0);
ALTER TABLE sleep_logs ADD COLUMN alcohol_last_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN exercise_minutes INTEGER CHECK(exercise_minutes IS NULL OR exercise_minutes BETWEEN 0 AND 1440);
ALTER TABLE sleep_logs ADD COLUMN exercise_last_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN exercise_intensity_score INTEGER CHECK(exercise_intensity_score IS NULL OR exercise_intensity_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN nap_minutes_daytime INTEGER CHECK(nap_minutes_daytime IS NULL OR nap_minutes_daytime BETWEEN 0 AND 720);
ALTER TABLE sleep_logs ADD COLUMN stress_score INTEGER CHECK(stress_score IS NULL OR stress_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN evening_mood_score INTEGER CHECK(evening_mood_score IS NULL OR evening_mood_score BETWEEN 1 AND 10);
ALTER TABLE sleep_logs ADD COLUMN screen_minutes_before_bed INTEGER CHECK(screen_minutes_before_bed IS NULL OR screen_minutes_before_bed BETWEEN 0 AND 1440);
ALTER TABLE sleep_logs ADD COLUMN last_meal_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN last_meal_note TEXT NOT NULL DEFAULT '';
ALTER TABLE sleep_logs ADD COLUMN medication_status TEXT NOT NULL DEFAULT '' CHECK(medication_status IN ('', 'none', 'taken'));
ALTER TABLE sleep_logs ADD COLUMN medications_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE sleep_logs ADD COLUMN medication_note TEXT NOT NULL DEFAULT '';
ALTER TABLE sleep_logs ADD COLUMN environment_noise TEXT NOT NULL DEFAULT '' CHECK(environment_noise IN ('', 'quiet', 'moderate', 'noisy'));
ALTER TABLE sleep_logs ADD COLUMN environment_light TEXT NOT NULL DEFAULT '' CHECK(environment_light IN ('', 'dark', 'dim', 'bright'));
ALTER TABLE sleep_logs ADD COLUMN environment_temperature TEXT NOT NULL DEFAULT '' CHECK(environment_temperature IN ('', 'cold', 'comfortable', 'warm', 'hot'));
ALTER TABLE sleep_logs ADD COLUMN environment_note TEXT NOT NULL DEFAULT '';
ALTER TABLE sleep_logs ADD COLUMN factors_note TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0012_v1_1_8_sleep_journal', datetime('now'));
