-- Event plans + deliverables checklist, for partner events and our own events.
-- Drives /admin/event-plans and the event-ops emails to the marketing team
-- (day-before brief, overdue deliverables, Monday digest).

create table if not exists event_plans (
    id                 uuid primary key default gen_random_uuid(),
    name               text not null,                 -- same name used in Event stock (event_inventory.event_name)
    starts_at          timestamptz,
    venue              text,
    address            text,
    contact_name       text,
    contact_phone      text,
    notes              text,
    status             text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
    linked_event_id    uuid references events(id) on delete set null,  -- a bookable event on the site, if any
    day_before_sent_at timestamptz,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now()
);
create index if not exists event_plans_starts_idx on event_plans (starts_at);
alter table event_plans enable row level security;  -- service key only

create table if not exists event_deliverables (
    id          uuid primary key default gen_random_uuid(),
    plan_id     uuid not null references event_plans(id) on delete cascade,
    title       text not null,
    kind        text not null default 'other' check (kind in ('pack', 'content', 'logistics', 'other')),
    owner       text,
    due_date    date,
    status      text not null default 'open' check (status in ('open', 'done')),
    done_at     timestamptz,
    notes       text,
    reminded_on date,          -- last day an overdue reminder went out (one per day max)
    sort        integer not null default 0,
    created_at  timestamptz not null default now()
);
create index if not exists event_deliverables_plan_idx on event_deliverables (plan_id, sort);
create index if not exists event_deliverables_open_idx on event_deliverables (status, due_date);
alter table event_deliverables enable row level security;  -- service key only
