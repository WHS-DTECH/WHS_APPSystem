ALTER TABLE library_unit_index ADD COLUMN subtopic TEXT NOT NULL DEFAULT '';

UPDATE library_unit_index AS item
SET subtopic = details.details->>'subtopic'
FROM library_unit_details AS details
WHERE details.source_id = item.source_id
  AND details.details->>'unit' = item.unit_name
  AND details.details->>'years' = item.years
  AND details.details->>'pathway' = item.pathway
  AND jsonb_typeof(details.details->'subtopic') = 'string';
