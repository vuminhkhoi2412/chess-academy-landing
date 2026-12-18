-- Khởi tạo lược đồ Postgres cho Global Chess Academy (Supabase).
-- Dùng chung cho: Supabase CLI (`supabase db push`), `npm run db:migrate`, và PGlite trong unit test.

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
  active        SMALLINT NOT NULL DEFAULT 1,
  created_at    BIGINT NOT NULL,
  last_login_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (LOWER(username));

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_failures (
  id       BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  ip       TEXT NOT NULL,
  at       BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS login_failures_at ON login_failures(at);

CREATE TABLE IF NOT EXISTS audit_log (
  id       BIGSERIAL PRIMARY KEY,
  at       BIGINT NOT NULL,
  user_id  BIGINT,
  username TEXT,
  action   TEXT NOT NULL,
  target   TEXT,
  detail   TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at DESC);

CREATE TABLE IF NOT EXISTS feature_flags (
  key        TEXT PRIMARY KEY,
  enabled    SMALLINT NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id       BIGSERIAL PRIMARY KEY,
  slug     TEXT NOT NULL UNIQUE,
  name     TEXT NOT NULL,
  position INTEGER NOT NULL
);

INSERT INTO categories (slug, name, position) VALUES
  ('news', 'Tin tức', 0),
  ('knowledge', 'Kiến thức', 1),
  ('events', 'Giải đấu & Sự kiện', 2),
  ('stories', 'Câu chuyện học viên', 3),
  ('parents', 'Bí quyết cho phụ huynh', 4)
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS posts (
  id           BIGSERIAL PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  summary      TEXT NOT NULL,
  body         TEXT NOT NULL,
  body_format  TEXT NOT NULL DEFAULT 'html' CHECK (body_format IN ('text', 'html')),
  category_id  BIGINT REFERENCES categories(id),
  status       TEXT NOT NULL CHECK (status IN ('draft', 'published')),
  published_at BIGINT,
  created_at   BIGINT NOT NULL,
  created_by   TEXT,
  updated_at   BIGINT NOT NULL,
  updated_by   TEXT
);
CREATE INDEX IF NOT EXISTS posts_published ON posts (status, published_at DESC);
CREATE INDEX IF NOT EXISTS posts_category_id ON posts (category_id, status, published_at DESC);

CREATE OR REPLACE FUNCTION posts_set_default_category() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.category_id IS NULL THEN
    SELECT id INTO NEW.category_id FROM categories ORDER BY position, id LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS posts_default_category ON posts;
CREATE TRIGGER posts_default_category
  BEFORE INSERT ON posts
  FOR EACH ROW
  EXECUTE FUNCTION posts_set_default_category();

CREATE TABLE IF NOT EXISTS post_images (
  id       BIGSERIAL PRIMARY KEY,
  post_id  BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  file     TEXT NOT NULL,
  caption  TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS post_images_post ON post_images (post_id, position);

CREATE TABLE IF NOT EXISTS slides (
  id         BIGSERIAL PRIMARY KEY,
  file       TEXT NOT NULL,
  layout     TEXT NOT NULL DEFAULT 'photo' CHECK (layout IN ('photo', 'poster')),
  link       TEXT NOT NULL DEFAULT '',
  alt        TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL,
  enabled    SMALLINT NOT NULL DEFAULT 1,
  updated_at BIGINT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS slides_order ON slides (position, id);

CREATE TABLE IF NOT EXISTS tuition_prices (
  key        TEXT PRIMARY KEY,
  amount     INTEGER NOT NULL CHECK (amount > 0),
  updated_at BIGINT NOT NULL,
  updated_by TEXT
);
