import type { Migration } from './types';

/** Offering terms, the same columns in the official catalogue and in a user's own offerings. */
const TERMS = /* sql */ `
  offering_type            TEXT          NOT NULL CHECK (offering_type IN ('ipo', 'follow_on', 'rights', 'other')),
  exchange                 TEXT          NOT NULL DEFAULT 'EGX' REFERENCES market_exchanges (code),
  company_name             TEXT          NOT NULL CHECK (length(btrim(company_name)) BETWEEN 1 AND 160),
  symbol                   TEXT          CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  phase                    TEXT          NOT NULL DEFAULT 'scheduled' CHECK (phase IN ('scheduled', 'allocation_announced', 'listed', 'cancelled')),
  announcement_date        DATE,
  subscription_start       DATE,
  subscription_end         DATE,
  record_date              DATE,
  ex_date                  DATE,
  payment_deadline         DATE,
  expected_allocation_date DATE,
  expected_listing_date    DATE,
  offer_price              NUMERIC(18,4) CHECK (offer_price > 0),
  min_quantity             NUMERIC(18,4) CHECK (min_quantity > 0),
  max_quantity             NUMERIC(18,4) CHECK (max_quantity > 0),
  quantity_step            NUMERIC(18,4) CHECK (quantity_step > 0),
  min_amount               NUMERIC(14,2) CHECK (min_amount > 0),
  ratio_new                NUMERIC(20,6) CHECK (ratio_new > 0),
  ratio_base               NUMERIC(20,6) CHECK (ratio_base > 0),
  entitlement_rounding     TEXT          CHECK (entitlement_rounding IN ('round_down', 'keep')),
  excess_allowed           BOOLEAN,
  rights_tradable          BOOLEAN,
  rights_symbol            TEXT          CHECK (rights_symbol ~ '^[A-Z0-9.]{1,20}$'),
  rights_trading_start     DATE,
  rights_trading_end       DATE,
  prospectus_url           TEXT          CHECK (prospectus_url ~ '^https?://' AND length(prospectus_url) <= 500),
  source_name              TEXT          CHECK (length(source_name) <= 200),
  verified_on              DATE,
  terms                    TEXT          CHECK (length(terms) <= 2000),
  notes                    TEXT          CHECK (length(notes) <= 1000),
  cancel_reason            TEXT          CHECK (length(cancel_reason) <= 300),
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ   NOT NULL DEFAULT now()`;

/** The rules every offering's terms keep (named per table). */
const termChecks = (t: string) => /* sql */ `
  CONSTRAINT ck_${t}_window CHECK (subscription_start IS NULL OR subscription_end IS NULL OR subscription_start <= subscription_end),
  CONSTRAINT ck_${t}_quantities CHECK (min_quantity IS NULL OR max_quantity IS NULL OR min_quantity <= max_quantity),
  CONSTRAINT ck_${t}_record CHECK (ex_date IS NULL OR record_date IS NULL OR ex_date <= record_date),
  CONSTRAINT ck_${t}_rights CHECK (
    (ratio_new IS NULL) = (ratio_base IS NULL)
    AND (offering_type = 'rights' OR (ratio_new IS NULL AND entitlement_rounding IS NULL AND rights_tradable IS NULL AND rights_symbol IS NULL AND rights_trading_start IS NULL AND rights_trading_end IS NULL))
  ),
  CONSTRAINT ck_${t}_rights_trading CHECK (rights_trading_start IS NULL OR rights_trading_end IS NULL OR rights_trading_start <= rights_trading_end),
  CONSTRAINT ck_${t}_cancelled CHECK ((phase = 'cancelled') = (cancel_reason IS NOT NULL))`;

/** Rules of the subscription-related rewards (points: configuration, as in 0048). */
const RULES: [string, 'task' | 'achievement', number][] = [
  ['t_offering_review', 'task', 5],
  ['t_record_offering', 'task', 10],
  ['t_rights_entitlement', 'task', 10],
  ['t_eligibility_review', 'task', 10],
  ['t_track_application', 'task', 10],
  ['t_record_allocation', 'task', 15],
  ['t_reconcile_subscription', 'task', 20],
  ['t_subscription_review', 'task', 15],
  ['a_subscription_cycle', 'achievement', 40],
];

/** stock_interactions kinds (0048's list plus offering_review). */
const INTERACTIONS = [
  'holdings_review',
  'pl_review',
  'allocation_review',
  'performance_review',
  'risk_review',
  'volatility_review',
  'benchmark_compare',
  'rebalance_review',
  'price_chart',
  'dividend_history',
  'reinvestment_sim',
  'indices_review',
  'news_review',
  'corporate_action_review',
  'offering_review',
];

/**
 * IPOs, subscriptions, rights issues and their cash (additive only: no
 * existing row is changed; existing constraints are replaced by supersets).
 *
 * - market_offerings: the official offering calendar an admin publishes from
 *   the issuer's / exchange's announcement (source and verification date
 *   required). Global reference data: the app role may only read it.
 * - investment_offerings: offerings a user follows — copied from the
 *   catalogue ("official" while unchanged) or entered by the user
 *   ("unverified" until they confirm it from the announcement).
 * - investment_subscription_applications: the user's application (status
 *   draft → submitted → completed / rejected / cancelled, only as the user
 *   confirms it; nothing is ever sent to a broker or the exchange). Payment,
 *   allocation and refund states are derived from the records below.
 * - investment_subscription_allocations: each confirmed allocation result
 *   (quantity, price, charges); delivered shares are a purchase linked once
 *   (transaction_id unique) — or, for history already recorded, an existing
 *   purchase linked instead of a new one.
 * - investment_rights_movements: a rights position's lifecycle — exercise
 *   (a purchase, or an application), sale (a rights_sale transaction),
 *   expiry of what is left, adjustment. Voided, never deleted.
 * - investment_corporate_actions: a rights entitlement may name its
 *   offering; eligibility status (unverified / theoretical from the user's
 *   own history / confirmed), the basis of the calculation, and the rights'
 *   trading terms.
 * - investment_transactions: subscription_payment (portfolio cash → held for
 *   the application), subscription_refund (held → cash) and rights_sale;
 *   subscription_id links a payment, refund, the purchase of delivered shares
 *   or retained charges (paid from the held money) and the deposit /
 *   withdrawal that moved the money from / to a wallet; external_reference
 *   is the bank / broker reference (once per application).
 * - Rewards: nine rules, and the offering_review interaction.
 */
export const migration: Migration = {
  id: '0049_subscriptions',
  sql: /* sql */ `
CREATE TABLE market_offerings (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ${TERMS},
  security_id INTEGER REFERENCES market_securities (id) ON DELETE SET NULL,
  status      TEXT    NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'archived')),
  ${termChecks('market_offerings')},
  CONSTRAINT ck_market_offerings_source CHECK (verified_on IS NOT NULL AND (prospectus_url IS NOT NULL OR source_name IS NOT NULL))
);
CREATE INDEX idx_market_offerings_dates ON market_offerings (status, subscription_end DESC NULLS FIRST);
CREATE TRIGGER trg_market_offerings_updated_at BEFORE UPDATE ON market_offerings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT ON market_offerings TO pfm_app;

CREATE TABLE investment_offerings (
  id           INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  ${TERMS},
  catalog_id   INTEGER     REFERENCES market_offerings (id),
  catalog_version TIMESTAMPTZ,
  verification TEXT        NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'user_verified', 'official')),
  request_id   UUID,
  CONSTRAINT uq_investment_offerings_user_id UNIQUE (user_id, id),
  ${termChecks('investment_offerings')},
  CONSTRAINT ck_investment_offerings_official CHECK (verification <> 'official' OR catalog_id IS NOT NULL),
  CONSTRAINT ck_investment_offerings_catalog CHECK ((catalog_id IS NULL) = (catalog_version IS NULL))
);
-- One copy of a catalogue offering per user; one live offering per company, type and date.
CREATE UNIQUE INDEX uq_investment_offerings_catalog ON investment_offerings (user_id, catalog_id) WHERE catalog_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_offerings_same ON investment_offerings (user_id, offering_type, lower(btrim(company_name)), COALESCE(subscription_start, subscription_end, announcement_date)) WHERE phase <> 'cancelled';
CREATE UNIQUE INDEX uq_investment_offerings_request ON investment_offerings (user_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE investment_corporate_actions
  ADD COLUMN offering_id            INTEGER,
  ADD COLUMN eligibility_status     TEXT NOT NULL DEFAULT 'unverified' CHECK (eligibility_status IN ('unverified', 'theoretical', 'confirmed')),
  ADD COLUMN eligibility_basis      JSONB CHECK (jsonb_typeof(eligibility_basis) = 'object'),
  ADD COLUMN eligibility_checked_at TIMESTAMPTZ,
  ADD COLUMN rights_tradable        BOOLEAN,
  ADD COLUMN rights_symbol          TEXT CHECK (rights_symbol ~ '^[A-Z0-9.]{1,20}$'),
  ADD COLUMN rights_trading_start   DATE,
  ADD COLUMN rights_trading_end     DATE,
  ADD CONSTRAINT fk_investment_corporate_actions_offering FOREIGN KEY (user_id, offering_id) REFERENCES investment_offerings (user_id, id),
  ADD CONSTRAINT ck_investment_corporate_actions_rights_terms CHECK (
    action_type = 'rights' OR (offering_id IS NULL AND rights_tradable IS NULL AND rights_symbol IS NULL AND rights_trading_start IS NULL AND rights_trading_end IS NULL)
  ),
  ADD CONSTRAINT ck_investment_corporate_actions_eligibility CHECK (eligibility_status = 'unverified' OR eligibility_checked_at IS NOT NULL);
CREATE INDEX idx_investment_corporate_actions_offering ON investment_corporate_actions (offering_id) WHERE offering_id IS NOT NULL;

CREATE TABLE investment_subscription_applications (
  id                     INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id           INTEGER       NOT NULL,
  offering_id            INTEGER       NOT NULL,
  rights_action_id       INTEGER,
  asset_id               INTEGER,
  application_date       DATE          NOT NULL,
  requested_quantity     NUMERIC(18,4) NOT NULL CHECK (requested_quantity > 0),
  rights_quantity        NUMERIC(18,4) CHECK (rights_quantity > 0),
  subscription_price     NUMERIC(18,4) NOT NULL CHECK (subscription_price > 0),
  gross_amount           NUMERIC(14,2) NOT NULL,
  expected_fees          NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (expected_fees >= 0),
  status                 TEXT          NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'rejected', 'cancelled', 'completed')),
  submitted_at           TIMESTAMPTZ,
  reference_number       TEXT          CHECK (length(reference_number) <= 100),
  document_url           TEXT          CHECK (document_url ~ '^https?://' AND length(document_url) <= 500),
  notes                  TEXT          CHECK (length(notes) <= 1000),
  allocation_final_on    DATE,
  allocation_final_at    TIMESTAMPTZ,
  allocation_reference   TEXT          CHECK (length(allocation_reference) <= 300),
  expected_delivery_date DATE,
  closed_reason          TEXT          CHECK (length(closed_reason) <= 300),
  closed_at              TIMESTAMPTZ,
  completed_at           TIMESTAMPTZ,
  outcome_review         TEXT          CHECK (length(outcome_review) <= 2000),
  reviewed_at            TIMESTAMPTZ,
  historical             BOOLEAN       NOT NULL DEFAULT false,
  verification           TEXT          NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'user_verified')),
  request_id             UUID,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_subscription_applications_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_subscription_applications_portfolio FOREIGN KEY (user_id, portfolio_id) REFERENCES investment_portfolios (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_subscription_applications_offering FOREIGN KEY (user_id, offering_id) REFERENCES investment_offerings (user_id, id),
  -- Deferrable (still checked immediately unless deferred): it closes a cycle — transaction → application → entitlement →
  -- its exercise transaction — that a whole-database copy can only satisfy at commit.
  CONSTRAINT fk_investment_subscription_applications_rights FOREIGN KEY (user_id, rights_action_id) REFERENCES investment_corporate_actions (user_id, id) DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT fk_investment_subscription_applications_asset FOREIGN KEY (user_id, portfolio_id, asset_id) REFERENCES investment_assets (user_id, portfolio_id, id),
  CONSTRAINT ck_investment_subscription_applications_gross CHECK (gross_amount = round(requested_quantity * subscription_price, 2)),
  CONSTRAINT ck_investment_subscription_applications_rights CHECK ((rights_action_id IS NULL) = (rights_quantity IS NULL) AND (rights_quantity IS NULL OR rights_quantity <= requested_quantity)),
  CONSTRAINT ck_investment_subscription_applications_submitted CHECK (
    (status = 'draft' AND submitted_at IS NULL) OR (status IN ('submitted', 'rejected', 'completed') AND submitted_at IS NOT NULL) OR status = 'cancelled'
  ),
  CONSTRAINT ck_investment_subscription_applications_closed CHECK ((status IN ('rejected', 'cancelled')) = (closed_at IS NOT NULL) AND (closed_at IS NULL OR closed_reason IS NOT NULL)),
  CONSTRAINT ck_investment_subscription_applications_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL) AND (status <> 'completed' OR allocation_final_at IS NOT NULL)),
  CONSTRAINT ck_investment_subscription_applications_final CHECK ((allocation_final_on IS NULL) = (allocation_final_at IS NULL)),
  CONSTRAINT ck_investment_subscription_applications_review CHECK ((outcome_review IS NULL) = (reviewed_at IS NULL))
);
CREATE INDEX idx_investment_subscription_applications_portfolio ON investment_subscription_applications (portfolio_id);
CREATE INDEX idx_investment_subscription_applications_offering ON investment_subscription_applications (offering_id);
CREATE INDEX idx_investment_subscription_applications_rights ON investment_subscription_applications (rights_action_id) WHERE rights_action_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_subscription_applications_request ON investment_subscription_applications (user_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE investment_transactions DROP CONSTRAINT investment_transactions_type_check;
ALTER TABLE investment_transactions ADD CONSTRAINT investment_transactions_type_check
  CHECK (type IN ('deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'fee', 'tax', 'subscription_payment', 'subscription_refund', 'rights_sale'));
ALTER TABLE investment_transactions
  ADD COLUMN subscription_id    INTEGER,
  ADD COLUMN external_reference TEXT CHECK (length(btrim(external_reference)) BETWEEN 1 AND 100),
  ADD CONSTRAINT fk_investment_transactions_subscription FOREIGN KEY (user_id, subscription_id) REFERENCES investment_subscription_applications (user_id, id),
  ADD CONSTRAINT chk_investment_transactions_subscription CHECK (
    subscription_id IS NULL OR type IN ('deposit', 'withdrawal', 'buy', 'fee', 'subscription_payment', 'subscription_refund')
  ),
  ADD CONSTRAINT chk_investment_transactions_reference CHECK (external_reference IS NULL OR type IN ('subscription_payment', 'subscription_refund', 'rights_sale'));
ALTER TABLE investment_transactions DROP CONSTRAINT chk_investment_transactions_shape;
ALTER TABLE investment_transactions ADD CONSTRAINT chk_investment_transactions_shape CHECK (
  (type IN ('buy', 'sell', 'rights_sale') AND asset_id IS NOT NULL AND quantity IS NOT NULL AND unit_price IS NOT NULL
     AND gross_amount = round(quantity * unit_price, 2))
  OR (type = 'dividend' AND asset_id IS NOT NULL AND quantity IS NULL AND unit_price IS NULL)
  OR (type IN ('deposit', 'withdrawal') AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('fee', 'tax') AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
  OR (type IN ('subscription_payment', 'subscription_refund') AND subscription_id IS NOT NULL AND asset_id IS NULL AND quantity IS NULL AND unit_price IS NULL AND fees = 0 AND taxes = 0)
);
ALTER TABLE investment_transactions DROP CONSTRAINT chk_investment_transactions_net;
ALTER TABLE investment_transactions ADD CONSTRAINT chk_investment_transactions_net CHECK (
  net_amount = CASE type
    WHEN 'buy' THEN gross_amount + fees + taxes
    WHEN 'sell' THEN gross_amount - fees - taxes
    WHEN 'rights_sale' THEN gross_amount - fees - taxes
    WHEN 'dividend' THEN gross_amount - fees - taxes
    ELSE gross_amount END
);
ALTER TABLE investment_transactions DROP CONSTRAINT chk_investment_transactions_positive;
ALTER TABLE investment_transactions ADD CONSTRAINT chk_investment_transactions_positive CHECK (type IN ('buy', 'sell', 'rights_sale') OR gross_amount > 0);
CREATE INDEX idx_investment_transactions_subscription ON investment_transactions (subscription_id) WHERE subscription_id IS NOT NULL;
-- A bank / broker reference is recorded once per application (reversed records free it).
CREATE UNIQUE INDEX uq_investment_transactions_reference ON investment_transactions (subscription_id, type, lower(btrim(external_reference)))
  WHERE external_reference IS NOT NULL AND subscription_id IS NOT NULL AND reversed_at IS NULL;

CREATE TABLE investment_subscription_allocations (
  id                     INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  application_id         INTEGER       NOT NULL,
  result_date            DATE          NOT NULL,
  quantity               NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
  unit_price             NUMERIC(18,4) NOT NULL CHECK (unit_price > 0),
  gross_amount           NUMERIC(14,2) NOT NULL,
  fees                   NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  taxes                  NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (taxes >= 0),
  reference              TEXT          CHECK (length(reference) <= 300),
  expected_delivery_date DATE,
  delivered_on           DATE,
  transaction_id         INTEGER,
  linked_existing        BOOLEAN       NOT NULL DEFAULT false,
  voided_at              TIMESTAMPTZ,
  void_reason            TEXT          CHECK (length(void_reason) <= 300),
  request_id             UUID,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_subscription_allocations_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_subscription_allocations_application FOREIGN KEY (user_id, application_id) REFERENCES investment_subscription_applications (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_subscription_allocations_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES investment_transactions (user_id, id),
  CONSTRAINT ck_investment_subscription_allocations_gross CHECK (gross_amount = round(quantity * unit_price, 2)),
  CONSTRAINT ck_investment_subscription_allocations_delivery CHECK ((delivered_on IS NULL) = (transaction_id IS NULL) AND (NOT linked_existing OR transaction_id IS NOT NULL)),
  CONSTRAINT ck_investment_subscription_allocations_void CHECK ((voided_at IS NULL) = (void_reason IS NULL) AND (voided_at IS NULL OR transaction_id IS NULL))
);
CREATE INDEX idx_investment_subscription_allocations_application ON investment_subscription_allocations (application_id);
CREATE UNIQUE INDEX uq_investment_subscription_allocations_transaction ON investment_subscription_allocations (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_subscription_allocations_request ON investment_subscription_allocations (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE investment_rights_movements (
  id             INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  action_id      INTEGER       NOT NULL,
  kind           TEXT          NOT NULL CHECK (kind IN ('exercise', 'sale', 'expiry', 'adjustment')),
  movement_date  DATE          NOT NULL,
  quantity       NUMERIC(18,4) NOT NULL CHECK (quantity <> 0),
  transaction_id INTEGER,
  application_id INTEGER,
  reason         TEXT          CHECK (length(reason) <= 300),
  voided_at      TIMESTAMPTZ,
  void_reason    TEXT          CHECK (length(void_reason) <= 300),
  request_id     UUID,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_rights_movements_user_id UNIQUE (user_id, id),
  -- Movements belong to their entitlement: they go only with it (a whole portfolio deleted).
  CONSTRAINT fk_investment_rights_movements_action FOREIGN KEY (user_id, action_id) REFERENCES investment_corporate_actions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_rights_movements_transaction FOREIGN KEY (user_id, transaction_id) REFERENCES investment_transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_rights_movements_application FOREIGN KEY (user_id, application_id) REFERENCES investment_subscription_applications (user_id, id) ON DELETE CASCADE,
  CONSTRAINT ck_investment_rights_movements_shape CHECK (
    (kind = 'exercise' AND quantity > 0 AND (transaction_id IS NULL) <> (application_id IS NULL))
    OR (kind = 'sale' AND quantity > 0 AND transaction_id IS NOT NULL AND application_id IS NULL)
    OR (kind = 'expiry' AND quantity > 0 AND transaction_id IS NULL AND application_id IS NULL)
    OR (kind = 'adjustment' AND transaction_id IS NULL AND application_id IS NULL AND reason IS NOT NULL)
  ),
  CONSTRAINT ck_investment_rights_movements_void CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX idx_investment_rights_movements_action ON investment_rights_movements (action_id);
CREATE UNIQUE INDEX uq_investment_rights_movements_transaction ON investment_rights_movements (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_rights_movements_application ON investment_rights_movements (application_id) WHERE application_id IS NOT NULL AND voided_at IS NULL;
-- What is left expires once.
CREATE UNIQUE INDEX uq_investment_rights_movements_expiry ON investment_rights_movements (action_id) WHERE kind = 'expiry' AND voided_at IS NULL;
CREATE UNIQUE INDEX uq_investment_rights_movements_request ON investment_rights_movements (user_id, request_id) WHERE request_id IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['investment_offerings', 'investment_subscription_applications', 'investment_subscription_allocations', 'investment_rights_movements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('CREATE TRIGGER trg_%s_audit AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_offerings, investment_subscription_applications TO pfm_app;
GRANT SELECT, INSERT, UPDATE ON investment_subscription_allocations TO pfm_app;
-- Rights movements are never edited: only voided (kept with the reason).
GRANT SELECT, INSERT ON investment_rights_movements TO pfm_app;
GRANT UPDATE (voided_at, void_reason) ON investment_rights_movements TO pfm_app;
CREATE TRIGGER trg_investment_offerings_updated_at BEFORE UPDATE ON investment_offerings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_subscription_applications_updated_at BEFORE UPDATE ON investment_subscription_applications FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_subscription_allocations_updated_at BEFORE UPDATE ON investment_subscription_allocations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Rewards: the subscription tasks / achievement and the offering_review interaction.
INSERT INTO stock_point_rules (rule, kind, points) VALUES
${RULES.map(([r, k, p]) => `  ('${r}', '${k}', ${p})`).join(',\n')};
ALTER TABLE stock_interactions DROP CONSTRAINT stock_interactions_kind_check;
ALTER TABLE stock_interactions ADD CONSTRAINT stock_interactions_kind_check CHECK (kind IN (${INTERACTIONS.map((k) => `'${k}'`).join(', ')}));
`,
};
