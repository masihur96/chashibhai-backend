-- ==============================================================================
-- Add quantity to negotiations & negotiation_offers, and negotiation_id to orders
-- ==============================================================================

ALTER TABLE negotiations ADD COLUMN IF NOT EXISTS quantity NUMERIC(10, 2);
ALTER TABLE negotiation_offers ADD COLUMN IF NOT EXISTS quantity NUMERIC(10, 2);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS negotiation_id UUID REFERENCES negotiations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_negotiation_id ON orders(negotiation_id);
