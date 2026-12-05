-- Organizer event management (Go To Market page): per-event cost log, plus
-- the profile-level vendor category.
--
-- RUN ONCE in the Supabase SQL editor AFTER merging the organizer-manage PR,
-- or run `pnpm --filter @workspace/db run push-force` (same effect).
-- The costs section of the manage page shows an honest "unavailable" state
-- until this runs; nothing else on the page depends on it.
--
-- This is NOT the removed PR #42 business-expenses log (a vendor-side log,
-- removed by PR #44, table never created in prod). These are per-event
-- organizer costs, a new concept. Do not confuse the two.
--
-- Access goes through the API server only (same posture as the other
-- VendorGrid tables); no RLS policies are created here on purpose. Do not
-- add permissive policies without an admin review.
--
-- Deleting an event removes its cost entries automatically
-- (ON DELETE CASCADE).

CREATE TABLE IF NOT EXISTS "event_costs" (
  "id" serial PRIMARY KEY,
  "event_id" integer NOT NULL REFERENCES "events" ("id") ON DELETE CASCADE,
  "category" text NOT NULL,
  "custom_label" text,
  "amount_cents" integer NOT NULL DEFAULT 0,
  "created_by" varchar NOT NULL REFERENCES "users" ("id"),
  "created_at" timestamp DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "event_costs_event_idx"
  ON "event_costs" ("event_id");

-- Profile-level vendor category: what the user sells (vendors) or organizes
-- (event coordinators). Picked in setup, editable on the profile, and read
-- by the per-category vendor tally on the organizer manage page.
-- Existing profiles stay NULL and show as "Uncategorized" in the tally.
ALTER TABLE "user_profiles"
  ADD COLUMN IF NOT EXISTS "category" text;
