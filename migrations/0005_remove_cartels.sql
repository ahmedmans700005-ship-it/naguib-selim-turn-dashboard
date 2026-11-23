DROP INDEX IF EXISTS idx_cartel_units_source_key;
DROP TABLE IF EXISTS cartel_units;
DROP TABLE IF EXISTS cartel_items;
DROP TABLE IF EXISTS cartel_import_batches;
DELETE FROM audit_log WHERE action LIKE 'cartel_%';
