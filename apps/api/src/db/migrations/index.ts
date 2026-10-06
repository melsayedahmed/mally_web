import { migration as m0001 } from './0001_initial_schema';
import { migration as m0002 } from './0002_seed_reference_data';
import { migration as m0003 } from './0003_master_data';
import { migration as m0004 } from './0004_associations';
import { migration as m0005 } from './0005_monthly_income_plans';
import { migration as m0006 } from './0006_central_timezone';
import { migration as m0007 } from './0007_gold';
import { migration as m0008 } from './0008_certificates';
import { migration as m0009 } from './0009_certificate_schedule_anchor';
import { migration as m0010 } from './0010_association_payouts';
import { migration as m0011 } from './0011_gold_optional_price_cashback';
import { migration as m0012 } from './0012_login_attempts';
import { migration as m0013 } from './0013_multi_tenant';
import { migration as m0014 } from './0014_account_deletion';
import { migration as m0015 } from './0015_admin_analytics';
import { migration as m0016 } from './0016_onboarding_notifications';
import { migration as m0017 } from './0017_import_batches';
import { migration as m0018 } from './0018_gamification';
import { migration as m0019 } from './0019_privacy_hardening';
import { migration as m0020 } from './0020_security_hardening';
import { migration as m0021 } from './0021_recurring_transactions';
import { migration as m0022 } from './0022_ai_assistant';
import { migration as m0023 } from './0023_push_subscriptions';
import { migration as m0024 } from './0024_notification_email';
import { migration as m0025 } from './0025_association_frequency';
import type { Migration } from './types';

/** Ordered list of all migrations. Append only. */
export const migrations: readonly Migration[] = [m0001, m0002, m0003, m0004, m0005, m0006, m0007, m0008, m0009, m0010, m0011, m0012, m0013, m0014, m0015, m0016, m0017, m0018, m0019, m0020, m0021, m0022, m0023, m0024, m0025];
