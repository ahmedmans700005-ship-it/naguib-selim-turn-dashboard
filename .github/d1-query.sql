SELECT json_object(
 'employees',(SELECT json_group_array(json_object('id',id,'name',name,'active',active,'frozen',frozen)) FROM employees WHERE name LIKE '%عبدالرحمن%'),
 'access',(SELECT json_group_array(json_object('day_key',x.day_key,'status',x.status,'updated_at',x.updated_at)) FROM employee_access_state x JOIN employees e ON e.id=x.employee_id WHERE e.name LIKE '%عبدالرحمن%'),
 'requests',(SELECT json_group_array(json_object('id',r.id,'status',r.status,'created_at',r.created_at,'reviewed_at',r.reviewed_at)) FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE e.name LIKE '%عبدالرحمن%'),
 'sessions',(SELECT json_group_array(json_object('day_key',d.day_key,'login_at',d.login_at)) FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id WHERE e.name LIKE '%عبدالرحمن%')
) AS abdelrahman_diagnostic;