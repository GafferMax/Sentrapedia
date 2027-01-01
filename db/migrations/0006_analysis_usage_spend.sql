-- What each person's analyses cost per UTC day, for the per-person share of the shared budget (src/lib/aadi/limits.ts).
-- Read and written only by src/lib/aadi/limits-store.ts. 0001 to 0005 are never edited.
--
-- Apply it before the release that reads it: the column has a default, so the release before it keeps working, also
-- after a rollback. The row-level security and the grants of analysis_usage (0003) already cover the new column.
begin;

alter table analysis_usage add column if not exists spent_usd numeric(12, 6) not null default 0;

commit;
