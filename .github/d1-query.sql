SELECT status, contacted_by_role, contacted_by_employee_id, COUNT(*) AS total,
SUM(CASE WHEN contact_note<>'' THEN 1 ELSE 0 END) AS with_note,
SUM(CASE WHEN contacted_at IS NOT NULL THEN 1 ELSE 0 END) AS with_contacted_at
FROM opportunities GROUP BY status,contacted_by_role,contacted_by_employee_id ORDER BY status,contacted_by_role,contacted_by_employee_id;
SELECT id,title,status,assigned_role,assigned_employee_id,contacted_by_role,contacted_by_employee_id,contact_note,contacted_at,updated_at
FROM opportunities ORDER BY updated_at DESC LIMIT 20;