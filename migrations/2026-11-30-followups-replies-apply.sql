-- Tailored follow-ups, drafted replies and the "apply directly" list (2026-11-30).
ALTER TABLE outreach ADD COLUMN followup_body TEXT;       -- tailored follow-up (Claude Code), else the template
ALTER TABLE outreach ADD COLUMN reply_draft TEXT;         -- suggested answer to a founder's reply; you send it
ALTER TABLE outreach ADD COLUMN reply_drafted_at TEXT;
ALTER TABLE companies ADD COLUMN apply_job_url TEXT;      -- posted job to apply to through its own form
ALTER TABLE companies ADD COLUMN apply_note TEXT;         -- cover note written for that exact job
ALTER TABLE companies ADD COLUMN apply_status TEXT;       -- NULL | applied | skipped
ALTER TABLE companies ADD COLUMN apply_updated_at TEXT;
