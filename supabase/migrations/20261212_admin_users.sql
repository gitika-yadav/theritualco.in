-- Team logins for the admin: one row per person, with a role and their own password.
-- Passwords are stored only as scrypt hashes; invite links only as sha256 hashes.
create table if not exists admin_users (
    id                uuid primary key default gen_random_uuid(),
    name              text not null,
    role              text not null check (role in ('marketing', 'ops')),
    email             text,
    password_hash     text,
    invite_hash       text,
    invite_expires_at timestamptz,
    active            boolean not null default true,
    created_at        timestamptz not null default now(),
    password_set_at   timestamptz,
    last_login_at     timestamptz
);
create index if not exists admin_users_invite_idx on admin_users (invite_hash);

-- Who did what in the admin (orders shipped, stock moved, newsletters sent...).
create table if not exists admin_activity (
    id        bigserial primary key,
    at        timestamptz not null default now(),
    user_id   uuid references admin_users(id) on delete set null,
    user_name text,
    role      text,
    action    text not null,
    detail    jsonb
);
create index if not exists admin_activity_at_idx on admin_activity (at desc);

-- Only the service key (Netlify functions) reads or writes these.
alter table admin_users enable row level security;
alter table admin_activity enable row level security;
