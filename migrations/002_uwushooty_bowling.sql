-- uwuShooty: let matches and leaderboard rows be Bowling, the fifth game.
-- Paste into the Supabase SQL editor of the shared uwuapps project and run
-- once, after 001. Safe to run again.
--
-- 001 wrote the game checks inline, so Postgres named them
-- <table>_game_check. They are dropped and made again with bowling in.
-- Bowling's gutter guide lives in the match's record (record.bumpers),
-- which the API plays again like every other match, so no column changes.

alter table uwushooty_games drop constraint if exists uwushooty_games_game_check;
alter table uwushooty_games
  add constraint uwushooty_games_game_check
  check (game in ('archery', 'darts', 'hoops', 'kicks', 'bowling'));

alter table uwushooty_leaderboard drop constraint if exists uwushooty_leaderboard_game_check;
alter table uwushooty_leaderboard
  add constraint uwushooty_leaderboard_game_check
  check (game in ('archery', 'darts', 'hoops', 'kicks', 'bowling'));
