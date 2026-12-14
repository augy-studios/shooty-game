-- uwuShooty: the skill used by online matches (see 003_uwugames_matchmaking.sql).
-- Paste into the Supabase SQL editor of the shared uwuapps project and run
-- once, after 001 to 003. Safe to run again.
--
-- A browser's skill is its percentile, 0 to 1 with 1 the best, among every
-- browser with a ranked match in the same game. A browser's strength in a
-- game is the mean of its three best leaderboard scores there (fewer if it
-- has fewer), so one lucky match does not decide it. The scores come from
-- matches this browser started (uwushooty_games.client_key) that went on the
-- leaderboard; the browser sends nothing. Ties count half. The result is the
-- browser's best percentile over the games it has played, or null when it
-- has no ranked match or is the only one in its games.
create or replace function uwushooty_match_skill(p_client_key text)
returns real
language sql
stable
as $$
  with scored as (
    select
      l.game,
      g.client_key,
      l.score,
      row_number() over (partition by l.game, g.client_key order by l.score desc, l.created_at asc) as rn
    from uwushooty_leaderboard l
    join uwushooty_games g on g.id = l.game_id
  ),
  strength as (
    select game, client_key, avg(score)::float8 as s
    from scored
    where rn <= 3
    group by game, client_key
  ),
  mine as (
    select game, s from strength where client_key = p_client_key
  ),
  placed as (
    select
      count(*) filter (where o.s < m.s) as below,
      count(*) filter (where o.s = m.s) as tied,
      count(*) as others
    from mine m
    join strength o on o.game = m.game and o.client_key <> p_client_key
    group by m.game, m.s
  )
  select max((below + 0.5 * tied) / others)::real
  from placed
  where others > 0;
$$;

revoke all on function uwushooty_match_skill(text) from public, anon, authenticated;
grant execute on function uwushooty_match_skill(text) to service_role;
