-- Initial THCS LMS schema for Netlify Database (Postgres)

CREATE TABLE IF NOT EXISTS lms_state (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  last_modified BIGINT NOT NULL DEFAULT 0,
  cleared_at BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lms_exam_attempts (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL DEFAULT '',
  student_id TEXT NOT NULL DEFAULT '',
  data JSONB NOT NULL,
  created_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_lms_exam_attempts_exam_stu ON lms_exam_attempts (exam_id, student_id);

CREATE TABLE IF NOT EXISTS lms_gradebook (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lms_gradebook_stu_sub ON lms_gradebook (student_id, subject_id);

CREATE TABLE IF NOT EXISTS lms_submissions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL DEFAULT '',
  student_id TEXT NOT NULL DEFAULT '',
  data JSONB NOT NULL,
  updated_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_lms_submissions_asm_stu ON lms_submissions (assignment_id, student_id);

CREATE TABLE IF NOT EXISTS proctor_rooms (
  exam_id TEXT PRIMARY KEY,
  base_exam_id TEXT NOT NULL,
  class_id TEXT NOT NULL DEFAULT '',
  late_threshold_minutes INTEGER NOT NULL DEFAULT 5,
  open_time TEXT,
  created_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_proctor_rooms_base ON proctor_rooms (base_exam_id);

CREATE TABLE IF NOT EXISTS proctor_students (
  room_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  data JSONB NOT NULL,
  last_heartbeat BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_proctor_students_room ON proctor_students (room_id);

CREATE TABLE IF NOT EXISTS proctor_audio (
  id TEXT PRIMARY KEY,
  data_url TEXT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS realtime_channels (
  channel_key TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at BIGINT NOT NULL DEFAULT 0
);
