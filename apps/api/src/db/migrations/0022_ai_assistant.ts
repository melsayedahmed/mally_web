import type { Migration } from './types';

/**
 * AI financial assistant (no existing data is changed).
 *
 * - users.ai_consent_at: the account agreed to send a summary of its own
 *   figures to the AI provider. Until then nothing is sent.
 * - ai_conversations / ai_messages: the account's own questions and answers,
 *   isolated by Row Level Security like every other user table (composite
 *   foreign key, so a message can only belong to its owner's conversation).
 *   Token counts per message give the per-account daily usage limit.
 *   Deleting a conversation (or the account) removes its messages.
 */
export const migration: Migration = {
  id: '0022_ai_assistant',
  sql: /* sql */ `
ALTER TABLE users ADD COLUMN ai_consent_at TIMESTAMPTZ;

CREATE TABLE ai_conversations (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_ai_conversations_user_id UNIQUE (user_id, id)
);
CREATE INDEX idx_ai_conversations_user ON ai_conversations (user_id, updated_at DESC, id DESC);
ALTER TABLE ai_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_conversations USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON ai_conversations TO pfm_app;
GRANT UPDATE (title, updated_at) ON ai_conversations TO pfm_app;
CREATE TRIGGER trg_ai_conversations_updated_at BEFORE UPDATE ON ai_conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE ai_messages (
  id              INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  conversation_id INTEGER     NOT NULL,
  role            TEXT        NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT        NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
  model           TEXT        CHECK (length(model) <= 100),
  input_tokens    INTEGER     NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens   INTEGER     NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_messages_conversation FOREIGN KEY (user_id, conversation_id) REFERENCES ai_conversations (user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_ai_messages_conversation ON ai_messages (user_id, conversation_id, id);
CREATE INDEX idx_ai_messages_usage ON ai_messages (user_id, created_at);
ALTER TABLE ai_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_messages USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON ai_messages TO pfm_app;
`,
};
