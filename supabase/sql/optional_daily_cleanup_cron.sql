-- OPTIONAL: run public.mc_cleanup() every day at 04:00 UTC with pg_cron (available on the free plan).
-- Run once in Supabase → SQL Editor after the main migration. To stop it:  select cron.unschedule('mc-daily-cleanup');
create extension if not exists pg_cron;
select cron.schedule('mc-daily-cleanup', '0 4 * * *', $$ select public.mc_cleanup(); $$);
