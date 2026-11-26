ALTER TABLE "runtime_configs"
  ADD COLUMN IF NOT EXISTS "version" BIGINT NOT NULL DEFAULT 0;

-- Build the atomic deployment snapshot from the three legacy keys. Runtime code keeps
-- a production-safe env fallback for empty installations, while existing installations
-- are migrated without waiting for a subsequent admin save.
WITH legacy AS (
  SELECT
    COALESCE(
      MAX(CASE WHEN "key" = 'platformConfig' THEN "value" END)::jsonb,
      '{}'::jsonb
    ) AS platform,
    COALESCE(
      MAX(CASE WHEN "key" = 'authConfig' THEN "value" END)::jsonb,
      '{}'::jsonb
    ) AS auth,
    COALESCE(
      MAX(CASE WHEN "key" = 'oauthConfig' THEN "value" END)::jsonb,
      '{}'::jsonb
    ) AS oauth
  FROM "runtime_configs"
), normalized AS (
  SELECT
    CASE
      WHEN lower(COALESCE(platform->>'region', '')) IN ('domestic', 'cn', 'china') THEN 'domestic'
      WHEN lower(COALESCE(platform->>'region', '')) IN ('overseas', 'global', 'intl', 'international') THEN 'overseas'
      WHEN lower(COALESCE(auth->>'provider', '')) = 'authing' THEN 'domestic'
      WHEN lower(COALESCE(auth->>'provider', '')) = 'auth0' THEN 'overseas'
      ELSE NULL
    END AS region,
    platform,
    oauth
  FROM legacy
)
INSERT INTO "runtime_configs" ("key", "value", "version", "created_at", "updated_at")
SELECT
  'deploymentConfig',
  jsonb_build_object(
    'region', region,
    'currency', lower(COALESCE(NULLIF(platform->>'currency', ''), CASE WHEN region = 'domestic' THEN 'cny' ELSE 'usd' END)),
    'defaultLanguage', lower(COALESCE(NULLIF(platform->>'defaultLanguage', ''), CASE WHEN region = 'domestic' THEN 'zh' ELSE 'en' END)),
    'oauth', oauth
  )::text,
  -- Downstream starts at v0 so Admin's first authoritative v1 snapshot always wins,
  -- even when legacy values drifted between service databases.
  0,
  NOW(),
  NOW()
FROM normalized
WHERE region IS NOT NULL
ON CONFLICT ("key") DO NOTHING;
