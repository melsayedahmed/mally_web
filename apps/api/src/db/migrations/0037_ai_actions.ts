import type { Migration } from './types';

/**
 * AI assistant actions (natural-language financial operations).
 *
 * - users.ai_direct_execution: the account lets complete, low-risk commands
 *   (expense, income, card purchase) run without a confirmation. Off for
 *   every account — existing ones included — until the user turns it on.
 * - ai_actions: an operation the assistant prepared — the tool, the payload
 *   of the user's own ids resolved by the server, the preview shown, and
 *   what happened (pending → executed / cancelled / failed / expired).
 *   request_id is passed to the services that accept one, and the status
 *   moves under a row lock in the same transaction as the operation, so a
 *   repeated confirmation never runs it twice. The result (the record
 *   created) is set exactly when it was executed. Isolated by Row Level
 *   Security like every user table; deleted with its conversation (the
 *   records it created stay — they are ordinary transactions).
 * - ai_messages.meta: a follow-up question's choices, or the action a
 *   message prepared. ai_messages.request_id: a retried question returns
 *   the first answer instead of asking (or acting) again.
 */
export const migration: Migration = {
  id: '0037_ai_actions',
  sql: /* sql */ `
ALTER TABLE users ADD COLUMN ai_direct_execution BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE ai_messages
  ADD COLUMN meta JSONB,
  ADD COLUMN request_id UUID;
CREATE UNIQUE INDEX uq_ai_messages_request ON ai_messages (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE ai_actions (
  id              INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  conversation_id INTEGER     NOT NULL,
  tool            TEXT        NOT NULL CHECK (tool IN ('record_expense', 'record_income', 'transfer_money', 'record_debt', 'record_loan',
                                                       'record_debt_repayment', 'record_loan_repayment', 'record_card_purchase', 'record_card_repayment')),
  status          TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled', 'failed', 'expired')),
  payload         JSONB       NOT NULL,
  preview         JSONB       NOT NULL,
  request_id      UUID        NOT NULL,
  auto            BOOLEAN     NOT NULL DEFAULT false,
  result          JSONB,
  error           TEXT        CHECK (length(error) <= 500),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  decided_at      TIMESTAMPTZ,
  CONSTRAINT uq_ai_actions_user_id UNIQUE (user_id, id),
  CONSTRAINT uq_ai_actions_request UNIQUE (user_id, request_id),
  CONSTRAINT fk_ai_actions_conversation FOREIGN KEY (user_id, conversation_id) REFERENCES ai_conversations (user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_ai_actions_result CHECK ((status = 'executed') = (result IS NOT NULL)),
  CONSTRAINT chk_ai_actions_decided CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX idx_ai_actions_user ON ai_actions (user_id, conversation_id, id);
ALTER TABLE ai_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_actions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON ai_actions TO pfm_app;
GRANT UPDATE (status, result, error, decided_at) ON ai_actions TO pfm_app;
`,
};
