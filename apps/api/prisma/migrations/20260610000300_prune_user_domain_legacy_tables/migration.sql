-- User service database ownership cleanup.
--
-- codesphere-user keeps only identity, tenants/members, local API key metadata,
-- API key provisioning outbox, and user-facing tickets. Billing, admin,
-- publisher/gateway topology, payment provider implementation, risk, campaign,
-- referral, and reporting tables are owned by their dedicated services.

DROP TABLE IF EXISTS
  "tenant_product_entitlements",
  "plan_prices",
  "booster_packs",
  "bundle_sku_items",
  "bundle_skus",
  "user_subscriptions",
  "coding_plan_entitlements",
  "order_audit_logs",
  "order_items",
  "orders",
  "payment_provider_instances",
  "balance_consumption_allocations",
  "balance_grants",
  "tenant_wallets",
  "user_wallets",
  "balance_transactions",
  "credit_transactions",
  "token_usage",
  "channels",
  "audit_logs",
  "announcements",
  "feature_flags",
  "system_prompts",
  "system_configs",
  "model_access",
  "payg_model_pricing_policies",
  "usage_pricing_policies",
  "model_pricing",
  "messages",
  "conversations",
  "admin_activity_logs",
  "admin_members",
  "admin_roles",
  "alerts",
  "idempotency_keys",
  "gateway_billing_events",
  "publisher_sync_jobs",
  "campaign_redemptions",
  "campaign_prices",
  "campaigns",
  "discount_code_redemptions",
  "discount_codes",
  "stripe_events",
  "user_segment_members",
  "user_segments",
  "plan_quota_templates",
  "recharge_tiers",
  "grant_redemptions",
  "credit_grant_rules",
  "risk_flags",
  "risk_lists",
  "risk_rules",
  "alert_events",
  "credit_policies",
  "referral_redemptions",
  "referral_codes",
  "referral_programs",
  "plans",
  "products"
CASCADE;

DROP TYPE IF EXISTS "ProductBillingMode";
DROP TYPE IF EXISTS "BundleItemBillingType";
DROP TYPE IF EXISTS "OrderItemStatus";
DROP TYPE IF EXISTS "SubscriptionStatus";
DROP TYPE IF EXISTS "OrderType";
DROP TYPE IF EXISTS "OrderStatus";
DROP TYPE IF EXISTS "PayChannel";
DROP TYPE IF EXISTS "CreditTxType";
DROP TYPE IF EXISTS "TransactionType";
DROP TYPE IF EXISTS "UsagePricingPolicyScope";
DROP TYPE IF EXISTS "SegmentRuleType";
DROP TYPE IF EXISTS "RechargeBonusType";
DROP TYPE IF EXISTS "GrantTriggerType";
DROP TYPE IF EXISTS "GrantRewardType";
DROP TYPE IF EXISTS "GrantExpirePolicy";
DROP TYPE IF EXISTS "GrantNotifyType";
DROP TYPE IF EXISTS "RiskRuleType";
DROP TYPE IF EXISTS "RiskAction";
DROP TYPE IF EXISTS "RiskListType";
DROP TYPE IF EXISTS "RiskSeverity";
DROP TYPE IF EXISTS "RiskFlagStatus";
DROP TYPE IF EXISTS "AlertEventCategory";
DROP TYPE IF EXISTS "AlertEventSeverity";
DROP TYPE IF EXISTS "AlertEventStatus";
DROP TYPE IF EXISTS "CreditPolicyScope";
DROP TYPE IF EXISTS "CreditPolicyTriggerAction";
DROP TYPE IF EXISTS "CreditPolicyRecoveryCondition";
DROP TYPE IF EXISTS "ReferralRewardCondition";
