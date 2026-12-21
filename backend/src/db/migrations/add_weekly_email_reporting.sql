-- ==============================================================================
-- MIGRATION: AUTOMATED WEEKLY ATTENDANCE EMAIL REPORTING SYSTEM
-- Safe, non-destructive migration for existing Attendance Tracking System
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ------------------------------------------------------------------------------
-- 1. ALLOW MISSING EMAILS ON STUDENTS & ENFORCE UNIQUENESS ONLY FOR NON-EMPTY EMAILS
-- Preserves all existing student records while allowing admins to save missing emails
-- later and preventing duplicate student records.
-- ------------------------------------------------------------------------------
ALTER TABLE public.students
  ALTER COLUMN email DROP NOT NULL;

-- Drop default unique constraint on students.email if present
ALTER TABLE public.students
  DROP CONSTRAINT IF EXISTS students_email_key;

DROP INDEX IF EXISTS public.idx_students_unique_nonempty_email;
CREATE UNIQUE INDEX idx_students_unique_nonempty_email
  ON public.students (LOWER(TRIM(email)))
  WHERE email IS NOT NULL AND TRIM(email) <> '';

-- ------------------------------------------------------------------------------
-- 2. EMAIL SETTINGS (NON-SECRET SENDER CONFIGURATION)
-- Credentials (SMTP password / API keys) MUST stay in backend env variables.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  sender_name TEXT NOT NULL DEFAULT 'College Attendance System',
  reply_to_email TEXT,
  weekly_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  cron_day_label TEXT NOT NULL DEFAULT 'Monday 08:00 AM IST',
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.email_settings (id, sender_name, weekly_enabled)
VALUES ('default', 'College Attendance System', TRUE)
ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. EMAIL DELIVERY LOGS
-- Tracks every automatic & manual send, skips, failures, retries, and batches.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_delivery_logs (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  batch_id UUID NOT NULL,
  student_id UUID REFERENCES public.students(id) ON DELETE CASCADE NOT NULL,
  student_email TEXT,
  reporting_period_start DATE NOT NULL,
  reporting_period_end DATE NOT NULL,
  reporting_period_label TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('success', 'failed', 'skipped')),
  sending_type TEXT NOT NULL CHECK (sending_type IN ('automatic', 'manual')),
  attempt_count INT NOT NULL DEFAULT 1,
  failure_reason TEXT,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast log filtering and duplicate detection
CREATE INDEX IF NOT EXISTS idx_email_logs_batch_id
  ON public.email_delivery_logs (batch_id);

CREATE INDEX IF NOT EXISTS idx_email_logs_student_period
  ON public.email_delivery_logs (student_id, reporting_period_start, reporting_period_end, sending_type);

CREATE INDEX IF NOT EXISTS idx_email_logs_sent_at
  ON public.email_delivery_logs (sent_at DESC);

-- CRITICAL DUPLICATE GUARD:
-- Prevents sending duplicate AUTOMATIC emails for the same student & reporting period,
-- while allowing MANUAL test sends independently without marking automatic as sent.
DROP INDEX IF EXISTS public.idx_unique_automatic_weekly_email_success;
CREATE UNIQUE INDEX idx_unique_automatic_weekly_email_success
  ON public.email_delivery_logs (student_id, reporting_period_start, reporting_period_end)
  WHERE sending_type = 'automatic' AND delivery_status = 'success';

-- ------------------------------------------------------------------------------
-- 4. RLS & PERMISSIONS (Aligned with existing public schema setup)
-- ------------------------------------------------------------------------------
ALTER TABLE public.email_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_delivery_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "email_settings_policy" ON public.email_settings;
CREATE POLICY "email_settings_policy"
  ON public.email_settings FOR ALL TO public USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "email_delivery_logs_policy" ON public.email_delivery_logs;
CREATE POLICY "email_delivery_logs_policy"
  ON public.email_delivery_logs FOR ALL TO public USING (true) WITH CHECK (true);

GRANT ALL ON public.email_settings TO anon, authenticated, postgres, service_role;
GRANT ALL ON public.email_delivery_logs TO anon, authenticated, postgres, service_role;
