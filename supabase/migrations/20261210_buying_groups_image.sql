-- ==============================================================================
-- Add group_image column to buying_groups table (Group Avatar URL)
-- ==============================================================================

ALTER TABLE buying_groups ADD COLUMN IF NOT EXISTS group_image TEXT;
