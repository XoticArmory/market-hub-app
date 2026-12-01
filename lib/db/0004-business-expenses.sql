-- Business expenses: what a vendor spends to run the business — materials,
-- filament and packaging that go into products (cost of goods sold) as well
-- as booth fees, mileage, advertising, supplies and other operating costs.
-- The annual report in My File Folder itemizes every expense and adds the
-- COGS ones to cost of goods sold.
--
-- RUN ONCE in the Supabase SQL editor AFTER merging the expenses PR,
-- or run `pnpm --filter @workspace/db run push-force` (same effect).
-- The expense endpoints (GET/POST/DELETE /api/business-expenses) return an
-- empty list / a setup message until this table exists.
--
-- Access goes through the API server only (same posture as the other
-- VendorGrid tables); no RLS policies are created here on purpose. Do not
-- add permissive policies without an admin review.
--
-- Deleting a user removes their expenses automatically (ON DELETE CASCADE).
-- Deleting an event unlinks its expenses (event_id set to NULL) but keeps them.

CREATE TABLE IF NOT EXISTS "business_expenses" (
  "id" serial PRIMARY KEY,
  "user_id" varchar NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
  "category" text NOT NULL,
  "description" text NOT NULL,
  "amount_cents" integer NOT NULL,
  "is_cogs" boolean NOT NULL DEFAULT false,
  "expense_date" timestamp NOT NULL,
  "event_id" integer REFERENCES "events" ("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "business_expenses_user_date_idx"
  ON "business_expenses" ("user_id", "expense_date");
