-- Referral tracker migration
-- Creates outreach_accounts, outreach_activities, turned_away_requests,
-- adds referral columns to booking_requests and appointments,
-- and adds is_outreach flag to providers.
-- All new columns on existing tables are optional — existing rows unaffected.

-- OUTREACH ACCOUNTS
CREATE TABLE IF NOT EXISTS outreach_accounts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  practice_id    UUID NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  type           TEXT NOT NULL CHECK (type IN (
                   'pediatric_office','urgent_care','school',
                   'daycare','ob_lactation','other')),
  address        TEXT,
  city           TEXT,
  state          TEXT,
  phone          TEXT,
  contact_name   TEXT,
  contact_role   TEXT,
  status         TEXT NOT NULL DEFAULT 'not_contacted' CHECK (status IN (
                   'not_contacted','visited','interested','referring')),
  market         TEXT CHECK (market IN (
                   'Charlotte','Raleigh','Leesburg/NOVA',
                   'Greenville (SC)','Charleston (SC)',
                   'Winston-Salem','Greensboro')),
  owner_id       UUID REFERENCES providers(id) ON DELETE SET NULL,
  referral_code  TEXT UNIQUE NOT NULL,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ACTIVITY LOG
CREATE TABLE IF NOT EXISTS outreach_activities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  practice_id     UUID NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  account_id      UUID NOT NULL REFERENCES outreach_accounts(id) ON DELETE CASCADE,
  activity_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  type            TEXT NOT NULL CHECK (type IN (
                    'in_person','phone','email','other')),
  contact_person  TEXT,
  note            TEXT,
  next_step_date  DATE,
  logged_by       UUID NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- TURNED-AWAY REQUESTS
CREATE TABLE IF NOT EXISTS turned_away_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  practice_id         UUID NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  request_date        DATE NOT NULL DEFAULT CURRENT_DATE,
  market              TEXT CHECK (market IN (
                        'Charlotte','Raleigh','Leesburg/NOVA',
                        'Greenville (SC)','Charleston (SC)',
                        'Winston-Salem','Greensboro')),
  referral_account_id UUID REFERENCES outreach_accounts(id) ON DELETE SET NULL,
  reason              TEXT NOT NULL CHECK (reason IN (
                        'no_clinician','outside_service_area',
                        'under_weight_minimum','other')),
  notes               TEXT,
  logged_by           UUID NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- LINK BOOKING REQUESTS TO AN OUTREACH ACCOUNT
ALTER TABLE booking_requests
  ADD COLUMN IF NOT EXISTS referral_account_id UUID REFERENCES outreach_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referral_code_used  TEXT;

-- LINK APPOINTMENTS TO AN OUTREACH ACCOUNT
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS referral_account_id UUID REFERENCES outreach_accounts(id) ON DELETE SET NULL;

-- OUTREACH ROLE FLAG ON PROVIDERS
ALTER TABLE providers
  ADD COLUMN IF NOT EXISTS is_outreach BOOLEAN NOT NULL DEFAULT FALSE;
