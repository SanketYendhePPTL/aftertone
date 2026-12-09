CREATE TABLE auth_users (
  id TEXT PRIMARY KEY NOT NULL,
  google_subject TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_challenges (
  token_hash TEXT PRIMARY KEY NOT NULL,
  nonce_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_challenge_expiry ON auth_challenges (expires_at);
--> statement-breakpoint
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_session_expiry ON auth_sessions (expires_at);
--> statement-breakpoint
CREATE INDEX auth_session_user ON auth_sessions (user_id, expires_at DESC);
