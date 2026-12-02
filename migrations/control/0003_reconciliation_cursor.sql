CREATE TABLE reconciliation_sweep (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor TEXT
);

INSERT INTO reconciliation_sweep (id) VALUES (1);
