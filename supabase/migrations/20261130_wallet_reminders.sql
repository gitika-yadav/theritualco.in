alter table public.wallet_credit_lots
  add column if not exists reminded_at timestamptz;

create index if not exists wallet_credit_lots_reminder_idx
  on public.wallet_credit_lots (reminded_at, expires_at)
  where reminded_at is null;
