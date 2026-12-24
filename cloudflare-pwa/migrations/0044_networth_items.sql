-- v2.79.0 (Pkg NS1): store per-account, per-holding, and per-liability snapshot items
-- Backward-compatible additive migration; existing snapshots default to '[]' (no item detail).
ALTER TABLE networth_history ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]';
