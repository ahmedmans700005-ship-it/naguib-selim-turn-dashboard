SELECT id,name,active,frozen FROM employees WHERE name LIKE '%عبدالرحمن%';
SELECT e.id,e.name,x.day_key,x.status,x.updated_at FROM employee_access_state x JOIN employees e ON e.id=x.employee_id WHERE e.name LIKE '%عبدالرحمن%';
SELECT r.id,r.employee_id,e.name,r.status,r.created_at,r.reviewed_at FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE e.name LIKE '%عبدالرحمن%' ORDER BY r.id DESC LIMIT 10;
SELECT d.employee_id,e.name,d.day_key,d.login_at FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id WHERE e.name LIKE '%عبدالرحمن%' ORDER BY d.day_key DESC;
SELECT id,recipient_role,recipient_employee_id,message,created_at FROM notifications WHERE recipient_role='admin' ORDER BY id DESC LIMIT 10;