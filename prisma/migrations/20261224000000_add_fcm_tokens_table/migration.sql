-- CreateTable: fcm_tokens
CREATE TABLE IF NOT EXISTS "fcm_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "device_type" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fcm_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fcm_tokens_token_key" ON "fcm_tokens"("token");
CREATE INDEX IF NOT EXISTS "fcm_tokens_user_id_idx" ON "fcm_tokens"("user_id");

-- Backfill existing fcm_token values from profiles table
INSERT INTO "fcm_tokens" ("user_id", "token")
SELECT "id", "fcm_token"
FROM "profiles"
WHERE "fcm_token" IS NOT NULL AND TRIM("fcm_token") <> ''
ON CONFLICT ("token") DO NOTHING;
