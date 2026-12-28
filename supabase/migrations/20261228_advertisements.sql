-- ==============================================================================
-- Advertisements Banner Table Migration
-- ==============================================================================

CREATE TABLE IF NOT EXISTS advertisements (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title         TEXT,
  banner_url    TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('product', 'demand')),
  product_id    UUID REFERENCES products(id) ON DELETE CASCADE,
  demand_id     UUID REFERENCES demand_posts(id) ON DELETE CASCADE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  display_order INT NOT NULL DEFAULT 0,
  start_date    TIMESTAMPTZ,
  end_date      TIMESTAMPTZ,
  created_by    UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT advertisements_target_check CHECK (
    (type = 'product' AND product_id IS NOT NULL AND demand_id IS NULL) OR
    (type = 'demand' AND demand_id IS NOT NULL AND product_id IS NULL)
  ),
  CONSTRAINT advertisements_date_range_check CHECK (
    start_date IS NULL OR end_date IS NULL OR end_date > start_date
  )
);

CREATE INDEX IF NOT EXISTS idx_advertisements_type_active ON advertisements(type, is_active);
CREATE INDEX IF NOT EXISTS idx_advertisements_active_order ON advertisements(is_active, display_order);
CREATE INDEX IF NOT EXISTS idx_advertisements_product_id ON advertisements(product_id);
CREATE INDEX IF NOT EXISTS idx_advertisements_demand_id ON advertisements(demand_id);
