-- v2.53.0 (Pkg H1): monotonic revision counter for server PIN state, incremented atomically with every PIN write.
ALTER TABLE users ADD COLUMN pin_rev INTEGER NOT NULL DEFAULT 0;
