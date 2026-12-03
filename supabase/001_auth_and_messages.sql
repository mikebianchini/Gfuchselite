-- GFE login + messages (step 1). Run once in Supabase dashboard -> SQL editor.
-- Also enable: Authentication -> Providers -> Email (magic link / one-time code).
-- Nothing here changes the existing gfuchs_state row; the app keeps working until it is switched over.

-- Staff accounts. 'coach' (Gina) sees and manages every athlete. 'admin' (Mike) can do everything
-- a coach can AND add or remove staff. Add each person after they first sign in:
--   insert into staff (user_id, role) select id, 'admin' from auth.users where email = 'MIKE_EMAIL';
--   insert into staff (user_id, role) select id, 'coach' from auth.users where email = 'GINA_EMAIL';
create table if not exists staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role    text not null check (role in ('coach','admin')),
  created_at timestamptz not null default now()
);

-- Who may see which athlete. Gina adds rows by email BEFORE the person signs in;
-- claim_access() fills in user_id the first time that email signs in.
-- Parents and athletes are the same kind of row; role is only a label.
create table if not exists athlete_access (
  athlete_id text not null,
  email      text not null,
  role       text not null check (role in ('parent','athlete')),
  user_id    uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (athlete_id, email)
);
create index if not exists athlete_access_user on athlete_access (user_id);

create table if not exists messages (
  id          uuid primary key default gen_random_uuid(),
  athlete_id  text not null,
  sender      text not null check (sender in ('coach','family')),
  sender_user uuid references auth.users(id),
  body        text not null check (length(body) between 1 and 4000),
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz            -- deleting is permanent from the app's view; row kept for safety
);
create index if not exists messages_athlete on messages (athlete_id, created_at);

create or replace function is_coach() returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists (select 1 from staff where user_id = auth.uid()) $$;   -- coach or admin

create or replace function is_admin() returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists (select 1 from staff where user_id = auth.uid() and role = 'admin') $$;

create or replace function has_access(a text) returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists (select 1 from athlete_access where user_id = auth.uid() and athlete_id = a) $$;

-- Call right after sign-in: links this login to every athlete Gina granted to this email.
create or replace function claim_access() returns int
  language plpgsql security definer set search_path = public
  as $$
  declare n int;
  begin
    update athlete_access set user_id = auth.uid()
      where user_id is null and lower(email) = lower((select email from auth.users where id = auth.uid()));
    get diagnostics n = row_count;
    return n;
  end $$;

alter table staff enable row level security;
alter table athlete_access enable row level security;
alter table messages enable row level security;

-- staff: only an admin can add, change or remove staff; staff can read their own row
create policy staff_admin_all on staff for all using (is_admin()) with check (is_admin());
create policy staff_self_read on staff for select using (user_id = auth.uid());
-- athlete_access: Gina manages everything; a person can see their own rows
create policy access_coach_all on athlete_access for all using (is_coach()) with check (is_coach());
create policy access_self_read on athlete_access for select using (user_id = auth.uid());

-- messages: Gina sees all; a family member sees only their athletes' messages
create policy msg_read on messages for select
  using (deleted_at is null and (is_coach() or has_access(athlete_id)));
create policy msg_send_coach on messages for insert
  with check (is_coach() and sender = 'coach' and sender_user = auth.uid());
create policy msg_send_family on messages for insert
  with check (has_access(athlete_id) and sender = 'family' and sender_user = auth.uid());
-- delete = soft delete, by Gina or anyone with access to that athlete (everyone sees the same thread)
create policy msg_delete on messages for update
  using (is_coach() or has_access(athlete_id))
  with check (is_coach() or has_access(athlete_id));

alter publication supabase_realtime add table messages;
