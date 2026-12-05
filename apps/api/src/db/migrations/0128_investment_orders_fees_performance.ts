import type { Migration } from './types';

/**
 * EGX / investments improvements. Additive: no amount, quantity, price or date of any existing row changes.
 *
 * - investment_transactions.fee_category: what a stand-alone fee was for — the broker's subscription (e.g. Thndr's
 *   «رسوم الاشتراك»), a settlement fee, a bank / transfer fee, custody, or other — kept apart from trading commissions
 *   (those stay on their purchase / sale). NULL = not classified (every existing fee, except the verified mapping
 *   below). Only a fee can carry one. The user may classify a fee later (UPDATE of this column only).
 *   Verified mapping, applied once: fees the Thndr import recorded from Thndr's own labels (request id set, note
 *   exactly «ثاندر: رسوم الاشتراك» / «ثاندر: رسوم تسوية» / «ثاندر: رسوم بنكية») get their category. Nothing else
 *   is reclassified.
 * - investment_portfolios.performance_min_start: the starting value below which a period's time-weighted return is
 *   measured from the first day the portfolio reached it (a tiny starting balance makes a percentage meaningless).
 *   Default 1000 EGP; 0 turns it off. History is not discarded: the full-period figure is still reported beside it.
 * - investment_pending_orders: buy / sell orders you placed with your broker and that are not executed yet — stock,
 *   quantity, target (limit) price, order date, optional expiry — with their status (pending / executed / cancelled
 *   / expired; an executed order may point at the purchase / sale it became) and a one-shot "price is near your
 *   target" alert (threshold in %, re-armed when the order's price or threshold changes). The app records orders
 *   only: it does not send them to a broker or execute them.
 * - notify_pending_order(): the in-app notification of a triggered order alert of the current user, once per arming
 *   (dedupe key), respecting the "financial" in-app preference — as notify_investment_alert().
 */
export const migration: Migration = {
  id: '0128_investment_orders_fees_performance',
  sql: /* sql */ `
ALTER TABLE investment_transactions
  ADD COLUMN fee_category TEXT CHECK (fee_category IN ('platform_subscription', 'settlement', 'bank', 'custody', 'other'));
ALTER TABLE investment_transactions
  ADD CONSTRAINT chk_investment_transactions_fee_category CHECK (fee_category IS NULL OR type = 'fee');
GRANT UPDATE (fee_category) ON investment_transactions TO pfm_app;

UPDATE investment_transactions
   SET fee_category = CASE notes
         WHEN 'ثاندر: رسوم الاشتراك' THEN 'platform_subscription'
         WHEN 'ثاندر: رسوم تسوية' THEN 'settlement'
         WHEN 'ثاندر: رسوم بنكية' THEN 'bank'
       END
 WHERE type = 'fee' AND request_id IS NOT NULL AND fee_category IS NULL
   AND notes IN ('ثاندر: رسوم الاشتراك', 'ثاندر: رسوم تسوية', 'ثاندر: رسوم بنكية');

ALTER TABLE investment_portfolios
  ADD COLUMN performance_min_start NUMERIC(14,2) NOT NULL DEFAULT 1000 CHECK (performance_min_start >= 0 AND performance_min_start <= 100000000);

CREATE TABLE investment_pending_orders (
  id                      INTEGER       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  portfolio_id            INTEGER       NOT NULL,
  asset_id                INTEGER       NOT NULL,
  side                    TEXT          NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity                NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
  target_price            NUMERIC(18,4) NOT NULL CHECK (target_price > 0),
  order_date              DATE          NOT NULL,
  expires_on              DATE,
  status                  TEXT          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled', 'expired')),
  status_date             DATE,
  executed_transaction_id INTEGER,
  alert_percent           NUMERIC(5,2)  NOT NULL DEFAULT 2 CHECK (alert_percent >= 0 AND alert_percent <= 50),
  alert_armed_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  alerted_at              TIMESTAMPTZ,
  alerted_price           NUMERIC(18,4),
  alerted_price_date      DATE,
  note                    TEXT          CHECK (length(note) <= 300),
  request_id              UUID,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_investment_pending_orders_user_id UNIQUE (user_id, id),
  CONSTRAINT fk_investment_pending_orders_asset FOREIGN KEY (user_id, portfolio_id, asset_id) REFERENCES investment_assets (user_id, portfolio_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_investment_pending_orders_transaction FOREIGN KEY (user_id, executed_transaction_id) REFERENCES investment_transactions (user_id, id),
  CONSTRAINT ck_investment_pending_orders_expiry CHECK (expires_on IS NULL OR expires_on >= order_date),
  CONSTRAINT ck_investment_pending_orders_status CHECK ((status = 'pending') = (status_date IS NULL) AND (status_date IS NULL OR status_date >= order_date)),
  CONSTRAINT ck_investment_pending_orders_executed CHECK (executed_transaction_id IS NULL OR status = 'executed'),
  CONSTRAINT ck_investment_pending_orders_alert CHECK (
    (alerted_at IS NULL AND alerted_price IS NULL AND alerted_price_date IS NULL)
    OR (alerted_at IS NOT NULL AND alerted_price IS NOT NULL AND alerted_price_date IS NOT NULL)
  )
);
CREATE INDEX idx_investment_pending_orders_portfolio ON investment_pending_orders (user_id, portfolio_id, status);
CREATE INDEX idx_investment_pending_orders_open ON investment_pending_orders (user_id, asset_id) WHERE status = 'pending';
CREATE UNIQUE INDEX uq_investment_pending_orders_request ON investment_pending_orders (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_investment_pending_orders_transaction ON investment_pending_orders (user_id, executed_transaction_id) WHERE executed_transaction_id IS NOT NULL;

ALTER TABLE investment_pending_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON investment_pending_orders USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE TRIGGER trg_investment_pending_orders_updated_at BEFORE UPDATE ON investment_pending_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_investment_pending_orders_audit AFTER UPDATE OR DELETE ON investment_pending_orders FOR EACH ROW EXECUTE FUNCTION audit_row_change();
GRANT SELECT, INSERT, UPDATE, DELETE ON investment_pending_orders TO pfm_app;

/* The in-app notification of a triggered pending-order alert of the current user (once per arming; respects the "financial" preference). */
CREATE FUNCTION notify_pending_order(p_order_id INTEGER, p_title TEXT, p_message TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  uid INTEGER := app_user_id();
  o   RECORD;
  ins INTEGER;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'pending orders: no user in scope' USING ERRCODE = '42501'; END IF;
  SELECT po.id, po.portfolio_id, po.alert_armed_at, po.alerted_price, po.alerted_price_date
    INTO o
    FROM investment_pending_orders po
   WHERE po.id = p_order_id AND po.user_id = uid AND po.alerted_at IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
  SELECT uid, 'financial', 'investment_pending_order', left(p_title, 160), left(p_message, 1000), '/investments/' || o.portfolio_id || '?tab=orders',
         jsonb_build_object('orderId', o.id, 'price', o.alerted_price, 'priceDate', o.alerted_price_date),
         'pending_order:' || o.id || ':' || floor(extract(epoch FROM o.alert_armed_at) * 1000)::bigint
   WHERE NOT EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = uid AND NOT np.in_app_financial)
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS ins = ROW_COUNT;
  RETURN ins > 0;
END
$$;
REVOKE ALL ON FUNCTION notify_pending_order(INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_pending_order(INTEGER, TEXT, TEXT) TO pfm_app;
`,
};
