-- Add latitude, longitude, and address columns to profiles table (idempotent Supabase migration)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS address TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS profiles_latitude_longitude_idx
  ON public.profiles (latitude, longitude);
