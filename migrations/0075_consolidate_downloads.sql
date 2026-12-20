-- Retire the duplicate client-app link table (0074).
--
-- Client install links live in the operations catalog instead: apps plus
-- app_platforms, managed at Operations -> client downloads. The parallel
-- client_apps table added by 0074 is dropped here together with its indexes;
-- the table never shipped a seed row, so nothing else has to be migrated.

DROP INDEX IF EXISTS client_apps_order;
DROP INDEX IF EXISTS client_apps_enabled;
DROP TABLE IF EXISTS client_apps;
