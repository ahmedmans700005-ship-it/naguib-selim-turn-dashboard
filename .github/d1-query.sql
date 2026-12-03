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

-- Print actual approval rows for diagnosis.
