ALTER TABLE sources ADD COLUMN egress TEXT CHECK (egress IS NULL OR json_type(egress) = 'object');
