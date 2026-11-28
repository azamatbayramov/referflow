ALTER TABLE clients ADD COLUMN external_id text NOT NULL DEFAULT '' CHECK (length(external_id) <= 120);
CREATE UNIQUE INDEX clients_owner_external_id_idx ON clients (specialist_id, external_id) WHERE external_id <> '';
