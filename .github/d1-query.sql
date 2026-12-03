SELECT
  v.id AS event_id,
  v.opportunity_id,
  o.title,
  o.category,
  o.status,
  v.actor_role,
  v.actor_employee_id,
  v.actor_name,
  v.note AS approval_feedback,
  v.created_at AS approved_at,
  o.contacted_by_role,
  o.contacted_by_employee_id,
  o.contact_note AS saved_contact_note,
  o.contacted_at,
  o.assigned_role,
  o.assigned_employee_id,
  o.contact_attachment_name
FROM opportunity_events v
LEFT JOIN opportunities o ON o.id = v.opportunity_id
WHERE v.event_type = 'approved'
ORDER BY v.created_at DESC
LIMIT 500;

SELECT
  o.id,
  o.title,
  o.status,
  o.contacted_by_role,
  o.contacted_by_employee_id,
  o.contact_note,
  o.contacted_at,
  o.assigned_role,
  o.assigned_employee_id,
  COUNT(v.id) AS approved_event_count
FROM opportunities o
LEFT JOIN opportunity_events v
  ON v.opportunity_id = o.id AND v.event_type = 'approved'
GROUP BY o.id
HAVING approved_event_count > 0
ORDER BY COALESCE(o.contacted_at, o.updated_at) DESC
LIMIT 500;
-- Read-only audit rerun with JSON result output.
