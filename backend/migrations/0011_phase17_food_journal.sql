-- Phase 17: mindful food journal fields. Run once only.
ALTER TABLE meal_logs ADD COLUMN foods_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE meal_logs ADD COLUMN portion_size TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN hunger_score INTEGER CHECK(hunger_score IS NULL OR hunger_score BETWEEN 0 AND 10);
ALTER TABLE meal_logs ADD COLUMN pre_emotions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE meal_logs ADD COLUMN eating_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN mindfulness_score INTEGER CHECK(mindfulness_score IS NULL OR mindfulness_score BETWEEN 0 AND 10);
ALTER TABLE meal_logs ADD COLUMN eating_pace TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN distraction_score INTEGER CHECK(distraction_score IS NULL OR distraction_score BETWEEN 0 AND 10);
ALTER TABLE meal_logs ADD COLUMN distraction_sources_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE meal_logs ADD COLUMN body_awareness_score INTEGER CHECK(body_awareness_score IS NULL OR body_awareness_score BETWEEN 0 AND 10);
ALTER TABLE meal_logs ADD COLUMN satiety_state TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN enjoyment_score INTEGER CHECK(enjoyment_score IS NULL OR enjoyment_score BETWEEN 0 AND 10);
ALTER TABLE meal_logs ADD COLUMN post_mood TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN noticed_satiety TEXT NOT NULL DEFAULT '';
