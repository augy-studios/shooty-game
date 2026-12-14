-- uwuShooty: ranked online matches. Run after 001 to 004, in the Supabase SQL
-- editor of the shared uwuapps project. Safe to run again.
--
-- Run it before deploying the site version that ranks online matches: the
-- ranked start writes the new columns. Until then a host's ranked start fails
-- and the match is played Unranked; solo games never send a race id and are
-- not affected.
--
-- How a ranked online match is kept:
--   * Every person who plays in it (the host and each guest with a seat, never
--     a watcher) has their own row in uwushooty_games, under their own
--     client_key, like a solo ticket. The rows share race_id. The host's row
--     (race_host) holds the seed, the settings and the number of seats
--     (race_size); a guest's row is a copy of them. Each row keeps its own
--     created_at, which is what the overlap check and expiry use.
--   * The HOST binds the seats. Each guest tells the host its ticket id over
--     the data channel; the host never passes it on. When the match ends the
--     host's device reports the match with a map of seat to ticket id, and
--     uwushooty_race_finish binds those seats (race_seat) in one step, only
--     for rows of the same race. The host is seat 0. Seats are never
--     bound by the guests themselves, and never changed once bound.
--   * The match's one record is the host's, stored on the host's row. The API
--     plays it again and scores each person's bound seat from it, so a
--     guest's result never depends on anything the guest sends. A guest
--     whose seat is not bound yet, or before the host has reported, waits
--     (host_pending).
--   * Results go on their own board, uwushooty_online_leaderboard, with
--     its own views, never on the solo board.
--
-- RLS stays on with no policies and every function is service role only, as
-- in 001.

alter table uwushooty_games add column if not exists race_id uuid;
alter table uwushooty_games add column if not exists race_host boolean not null default false;
alter table uwushooty_games add column if not exists race_size smallint
  check (race_size is null or race_size between 2 and 10);
alter table uwushooty_games add column if not exists race_seat smallint
  check (race_seat is null or race_seat between 0 and 9);

create index if not exists uwushooty_games_race
  on uwushooty_games (race_id, created_at, id) where race_id is not null;
-- One host per race, and one row per seat.
create unique index if not exists uwushooty_games_race_host
  on uwushooty_games (race_id) where race_host;
create unique index if not exists uwushooty_games_race_seat
  on uwushooty_games (race_id, race_seat) where race_seat is not null;

create table if not exists uwushooty_online_leaderboard (
  id bigserial primary key,
  game text not null check (game in ('archery', 'darts', 'hoops', 'kicks', 'bowling')),
  name text not null,
  score int not null check (score >= 0),
  result text not null check (result in ('win', 'lose', 'draw')),
  difficulty text not null,
  length text not null,
  clock smallint not null,
  game_id uuid not null unique references uwushooty_games(id) on delete cascade,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists uwushooty_online_lb_game_name
  on uwushooty_online_leaderboard (game, lower(name), score desc);
create index if not exists uwushooty_online_lb_name_times
  on uwushooty_online_leaderboard (lower(name), started_at, finished_at);

alter table uwushooty_online_leaderboard enable row level security;

create or replace view uwushooty_online_best
with (security_invoker = true) as
select distinct on (game, lower(name)) game, name, score, result, difficulty, length, clock, created_at
from uwushooty_online_leaderboard
order by game, lower(name), score desc, created_at asc;

create or replace view uwushooty_online_total
with (security_invoker = true) as
select
  game,
  (array_agg(name order by created_at desc))[1] as name,
  sum(score)::bigint as total,
  count(*)::int as matches,
  (count(*) filter (where result = 'win'))::int as wins,
  max(created_at) as last_at
from uwushooty_online_leaderboard
group by game, lower(name);

-- Binds the seats of a race, from the host's map of seat to ticket id, in
-- one step. Called by uwushooty_race_finish for the host's row only.
-- p_seats is a JSON object like {"1": "<uuid>", "2": "<uuid>"}.
--
--   ok          every seat bound now or already bound the same way
--   bad_seats   a seat that is not 1 to race_size - 1, a ticket id that is
--               not a uuid, names the host's own row or any row twice, or
--               is not another row of this host's race
--   seat_taken  a seat or a row is already bound the other way
create or replace function uwushooty_race_bind(p_host_id uuid, p_seats jsonb)
returns text
language plpgsql
volatile
as $$
declare
  v_host uwushooty_games%rowtype;
  v_seat int;
  v_id uuid;
  v_row uwushooty_games%rowtype;
  v_seen uuid[] := '{}';
  e record;
begin
  select * into v_host from uwushooty_games where id = p_host_id;
  if not found or not v_host.race_host then return 'bad_seats'; end if;
  if p_seats is null or p_seats = '{}'::jsonb then return 'ok'; end if;
  if jsonb_typeof(p_seats) <> 'object' then return 'bad_seats'; end if;

  perform pg_advisory_xact_lock(hashtext('uwushooty_race:' || v_host.race_id::text));

  -- First every entry is checked; only then is anything bound.
  for e in select key, value from jsonb_each_text(p_seats) loop
    if e.key !~ '^[1-9]$' then return 'bad_seats'; end if;
    v_seat := e.key::int;
    if v_seat >= coalesce(v_host.race_size, 2) then return 'bad_seats'; end if;
    begin
      v_id := e.value::uuid;
    exception when others then
      return 'bad_seats';
    end;
    if v_id = v_host.id or v_id = any (v_seen) then return 'bad_seats'; end if;
    v_seen := v_seen || v_id;
    select * into v_row from uwushooty_games where id = v_id;
    if not found or v_row.race_id is distinct from v_host.race_id or v_row.race_host then return 'bad_seats'; end if;
    if v_row.race_seat is not null and v_row.race_seat <> v_seat then return 'seat_taken'; end if;
    if v_row.race_seat is null and exists (
      select 1 from uwushooty_games g where g.race_id = v_host.race_id and g.race_seat = v_seat and g.id <> v_id
    ) then
      return 'seat_taken';
    end if;
  end loop;

  for e in select key, value from jsonb_each_text(p_seats) loop
    update uwushooty_games set race_seat = e.key::int where id = e.value::uuid and race_seat is null;
  end loop;
  return 'ok';
end;
$$;

-- The end of a ranked match, sent by the page the moment it ends, as
-- uwushooty_finish is for a solo one. The API has played the record through
-- first.
--
--   host's row   stores the match's record (once; another is `mismatch`),
--                the end time, and binds the seats from p_seats.
--   guest's row  nothing is stored: a guest's result comes from the host's
--                record, so this is a no-op that answers ok.
--
--   not_found, expired, not_yours, mismatch   as uwushooty_finish
--   not_race    the row is a solo ticket
--   bad_seats, seat_taken                     see uwushooty_race_bind
create or replace function uwushooty_race_finish(p_game_id uuid, p_client_key text, p_record jsonb, p_seats jsonb)
returns table (status text, created_at timestamptz, finished_at timestamptz)
language plpgsql
volatile
as $$
#variable_conflict use_column
declare
  v_game uwushooty_games%rowtype;
  v_bind text;
begin
  select * into v_game from uwushooty_games where id = p_game_id for update;
  if not found then
    return query select 'not_found'::text, null::timestamptz, null::timestamptz;
    return;
  end if;
  if v_game.created_at < now() - interval '12 hours' then
    return query select 'expired'::text, null::timestamptz, null::timestamptz;
    return;
  end if;
  if p_client_key <> v_game.client_key then
    return query select 'not_yours'::text, null::timestamptz, null::timestamptz;
    return;
  end if;
  if v_game.race_id is null then
    return query select 'not_race'::text, null::timestamptz, null::timestamptz;
    return;
  end if;
  if not v_game.race_host then
    return query select 'ok'::text, v_game.created_at, coalesce(v_game.finished_at, now());
    return;
  end if;

  if v_game.record is not null and v_game.record <> p_record then
    return query select 'mismatch'::text, null::timestamptz, null::timestamptz;
    return;
  end if;
  v_bind := uwushooty_race_bind(p_game_id, p_seats);
  if v_bind <> 'ok' then
    return query select v_bind, null::timestamptz, null::timestamptz;
    return;
  end if;
  if v_game.record is null then
    update uwushooty_games set record = p_record, finished_at = now() where id = p_game_id
    returning finished_at into v_game.finished_at;
  end if;

  return query select 'ok'::text, v_game.created_at, v_game.finished_at;
end;
$$;

-- Puts a checked ranked match on the Online board. The API has worked out the
-- score. As uwushooty_submit, plus:
--
--   not_race       the row is a solo ticket
--   host_pending   a guest submitted before the host's device reported the
--                  match, or before its seat was bound by the host. THE RULE:
--                  a guest's result is its bound seat's, scored from the
--                  record on the host's row. Nothing the guest sends can
--                  change it, and seats are only bound by the host.
--   seat_taken     the seat the API scored is not the one bound to this row
--   overlap        also counts matches on the solo board
--
-- The host's own submit (seat 0, its own record, stored once) is as before.
-- A guest's p_record is ignored; pass null.
create or replace function uwushooty_online_submit(
  p_game_id uuid,
  p_client_key text,
  p_name text,
  p_record jsonb,
  p_score int,
  p_result text,
  p_seat int
)
returns table (status text, best_score int, rank bigint, total bigint, matches int, total_rank bigint)
language plpgsql
volatile
as $$
#variable_conflict use_column
declare
  v_game uwushooty_games%rowtype;
  v_host uwushooty_games%rowtype;
  v_best int;
  v_best_at timestamptz;
  v_total bigint;
  v_matches int;
begin
  select * into v_game from uwushooty_games where id = p_game_id for update;

  if not found then
    return query select 'not_found'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;
  if v_game.created_at < now() - interval '12 hours' then
    return query select 'expired'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;
  if p_client_key <> v_game.client_key then
    return query select 'not_yours'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;
  if v_game.race_id is null then
    return query select 'not_race'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;
  if exists (select 1 from uwushooty_online_leaderboard l where l.game_id = p_game_id) then
    return query select 'already_submitted'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;

  if v_game.race_host then
    -- The host: seat 0, and the record it reported.
    if p_seat <> 0 then
      return query select 'seat_taken'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
      return;
    end if;
    if v_game.record is null then
      update uwushooty_games set record = p_record, finished_at = now() where id = p_game_id
      returning finished_at into v_game.finished_at;
    elsif v_game.record <> p_record then
      return query select 'mismatch'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
      return;
    end if;
  else
    -- A guest: scored from the host's record, at the seat the host bound.
    select * into v_host from uwushooty_games g where g.race_id = v_game.race_id and g.race_host;
    if not found or v_host.record is null or v_game.race_seat is null then
      return query select 'host_pending'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
      return;
    end if;
    if v_game.race_seat <> p_seat then
      return query select 'seat_taken'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
      return;
    end if;
    -- The match ended when the host's device said so.
    v_game.finished_at := v_host.finished_at;
    update uwushooty_games set finished_at = v_host.finished_at where id = p_game_id and finished_at is null;
  end if;

  perform pg_advisory_xact_lock(hashtext('uwushooty_submit:' || lower(p_name)));

  if exists (
    select 1 from uwushooty_leaderboard l
    where lower(l.name) = lower(p_name) and l.started_at < v_game.finished_at and l.finished_at > v_game.created_at
  ) or exists (
    select 1 from uwushooty_online_leaderboard l
    where lower(l.name) = lower(p_name) and l.started_at < v_game.finished_at and l.finished_at > v_game.created_at
  ) then
    return query select 'overlap'::text, null::int, null::bigint, null::bigint, null::int, null::bigint;
    return;
  end if;

  insert into uwushooty_online_leaderboard (game, name, score, result, difficulty, length, clock, game_id, started_at, finished_at)
  values (v_game.game, p_name, p_score, p_result, v_game.difficulty, v_game.length, v_game.clock, p_game_id, v_game.created_at, v_game.finished_at);

  select l.score, l.created_at into v_best, v_best_at
  from uwushooty_online_leaderboard l
  where l.game = v_game.game and lower(l.name) = lower(p_name)
  order by l.score desc, l.created_at asc
  limit 1;

  select sum(l.score)::bigint, count(*)::int into v_total, v_matches
  from uwushooty_online_leaderboard l
  where l.game = v_game.game and lower(l.name) = lower(p_name);

  return query
  select
    'ok'::text,
    v_best,
    (
      select count(*) + 1
      from uwushooty_online_best b
      where b.game = v_game.game
        and (b.score > v_best or (b.score = v_best and b.created_at < v_best_at))
    ),
    v_total,
    v_matches,
    (
      select count(*) + 1
      from uwushooty_online_total t
      where t.game = v_game.game
        and lower(t.name) <> lower(p_name)
        and (
          t.total > v_total
          or (t.total = v_total and t.matches < v_matches)
          or (t.total = v_total and t.matches = v_matches)
        )
    );
end;
$$;

-- Service role only.
revoke all on function uwushooty_race_bind(uuid, jsonb) from public, anon, authenticated;
revoke all on function uwushooty_race_finish(uuid, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function uwushooty_online_submit(uuid, text, text, jsonb, int, text, int) from public, anon, authenticated;
grant execute on function uwushooty_race_bind(uuid, jsonb) to service_role;
grant execute on function uwushooty_race_finish(uuid, text, jsonb, jsonb) to service_role;
grant execute on function uwushooty_online_submit(uuid, text, text, jsonb, int, text, int) to service_role;
