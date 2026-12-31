-- Scoring ends at midnight. The leaderboard still hides at 11:00 PM.
update public.game set lock_at = '2027-01-01 00:00 America/New_York' where id;
