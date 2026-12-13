-- Waitlist moved from the "Waitlist" tab of the Google Sheet into Supabase (Dec 2026).
-- One row per signup. Homepage signups once per person; launch "notify me" signups
-- (source 'launch:<slug>[:<weight>]') once per product interest, so a person can appear more than once.
create table if not exists waitlist (
    id              bigserial primary key,
    name            text,
    email           text not null,
    phone           text,
    color           text,
    source          text,
    ip              text,
    created_at      timestamptz not null default now(),
    unsubscribed_at timestamptz,
    from_sheet      boolean not null default false
);
create index if not exists waitlist_email_idx on waitlist (lower(email));
create index if not exists waitlist_phone_idx on waitlist (phone);
create index if not exists waitlist_created_idx on waitlist (created_at);

-- Only the service key (Netlify functions) reads or writes it.
alter table waitlist enable row level security;

-- The existing sheet rows were imported once with from_sheet = true (not kept in git: personal data).
