-- CreateTable: advertisements
CREATE TABLE IF NOT EXISTS "advertisements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "title" TEXT,
    "banner_url" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "product_id" UUID,
    "demand_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "start_date" TIMESTAMPTZ,
    "end_date" TIMESTAMPTZ,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advertisements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "advertisements_type_check" CHECK ("type" IN ('product', 'demand')),
    CONSTRAINT "advertisements_target_check" CHECK (
        ("type" = 'product' AND "product_id" IS NOT NULL AND "demand_id" IS NULL) OR
        ("type" = 'demand' AND "demand_id" IS NOT NULL AND "product_id" IS NULL)
    ),
    CONSTRAINT "advertisements_date_range_check" CHECK (
        "start_date" IS NULL OR "end_date" IS NULL OR "end_date" > "start_date"
    )
);

CREATE INDEX IF NOT EXISTS "advertisements_type_is_active_idx" ON "advertisements"("type", "is_active");
CREATE INDEX IF NOT EXISTS "advertisements_is_active_display_order_idx" ON "advertisements"("is_active", "display_order");
CREATE INDEX IF NOT EXISTS "advertisements_product_id_idx" ON "advertisements"("product_id");
CREATE INDEX IF NOT EXISTS "advertisements_demand_id_idx" ON "advertisements"("demand_id");
