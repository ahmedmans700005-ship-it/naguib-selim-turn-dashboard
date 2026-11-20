SELECT json_object(
 'tables',(SELECT json_group_array(name) FROM sqlite_master WHERE type='table' AND name IN ('employees','shifts','active_day','employee_day_sessions','employee_access_state','interview_requests','notifications','push_subscriptions','push_config','turn_requests','audit_log','invoice_requests','domino_rooms')),
 'shift_columns',(SELECT json_group_array(name) FROM pragma_table_info('shifts')),
 'employee_columns',(SELECT json_group_array(name) FROM pragma_table_info('employees')),
 'request_columns',(SELECT json_group_array(name) FROM pragma_table_info('turn_requests'))
) AS schema_audit;

-- schema inventory only; no data writes

-- read-only verification
