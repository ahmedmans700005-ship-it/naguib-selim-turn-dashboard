SELECT 'STATUS' AS kind, status AS key, COUNT(*) AS total FROM opportunities GROUP BY status
UNION ALL
SELECT 'EVENT' AS kind, event_type AS key, COUNT(*) AS total FROM opportunity_events GROUP BY event_type
UNION ALL
SELECT 'APPROVED_NOT_ARCHIVED' AS kind, CAST(v.opportunity_id AS TEXT) AS key, COUNT(*) AS total
FROM opportunity_events v LEFT JOIN opportunities o ON o.id=v.opportunity_id
WHERE v.event_type='approved' AND (o.id IS NULL OR o.status<>'contacted')
GROUP BY v.opportunity_id
ORDER BY kind,key;