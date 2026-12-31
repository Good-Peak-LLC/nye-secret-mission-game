-- Scoring ends at 11:30 PM after all. The leaderboard still hides at 11:00 PM.
update public.game set lock_at = '2026-12-31 23:30 America/New_York' where id;
