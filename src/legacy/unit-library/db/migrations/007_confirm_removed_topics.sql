ALTER TABLE library_unit_index
  ADD COLUMN removal_confirmed BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE library_unit_index
SET removal_confirmed = TRUE
WHERE missing_from_source = TRUE
  AND ((source_id = 'J10' AND unit_name = 'STREAM Programme')
    OR (source_id = 'X02' AND unit_name = 'Licence Kits'));
