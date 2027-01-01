-- Add grade and grade_description columns to products and demand_posts tables (idempotent Supabase migration)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS grade VARCHAR(10) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS grade_description TEXT DEFAULT NULL;

ALTER TABLE public.demand_posts
  ADD COLUMN IF NOT EXISTS grade VARCHAR(10) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS grade_description TEXT DEFAULT NULL;
