CREATE TABLE auth_email_challenges (
  token_hash TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5)
);
--> statement-breakpoint
CREATE INDEX auth_email_challenge_expiry ON auth_email_challenges (expires_at);
--> statement-breakpoint
CREATE TABLE auth_email_issuances (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email_hash TEXT NOT NULL,
  address_hash TEXT NOT NULL,
  issued_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_email_issuance_expiry ON auth_email_issuances (issued_at);
--> statement-breakpoint
CREATE INDEX auth_email_issuance_recipient ON auth_email_issuances (email_hash, issued_at);
--> statement-breakpoint
CREATE INDEX auth_email_issuance_address ON auth_email_issuances (address_hash);
--> statement-breakpoint
CREATE INDEX auth_users_email ON auth_users (email);
