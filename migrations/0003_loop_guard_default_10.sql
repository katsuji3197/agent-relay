-- Raise existing rooms that still use the old loop-guard default of 5 to 10.
-- In-place UPDATE only: do not rebuild rooms, because messages and cursors
-- reference rooms(id) and D1 enforces foreign keys.
-- The column default in 0001 stays 5. Room creation goes through
-- scripts/register.mjs, which always sets loop_guard_limit explicitly (default 10).

UPDATE rooms
SET loop_guard_limit = 10
WHERE loop_guard_limit = 5;
