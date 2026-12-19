-- The erasure ledger's deleting principal (ADR 0018, #215): an agent's
-- deletion is erased 24 hours later by the scheduled run, and its `message`
-- entry names the principal that deleted the ids. Null for every other entry:
-- an organization's erasure and a purge name their acting user in the control
-- audit. An id, never an address (ADR 0010). Adding a nullable column needs no
-- rebuild, so every row and its id stay.
ALTER TABLE erasure_ledger ADD COLUMN principal_id TEXT;
