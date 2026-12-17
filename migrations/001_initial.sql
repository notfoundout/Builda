
CREATE TABLE IF NOT EXISTS builda_ledger_heads (
  owner_id TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS builda_events (
  owner_id TEXT NOT NULL,
  seq BIGINT NOT NULL CHECK (seq > 0),
  id UUID NOT NULL,
  created BIGINT NOT NULL,
  request_key TEXT,
  event TEXT NOT NULL,
  PRIMARY KEY (owner_id, seq),
  UNIQUE (owner_id, id),
  UNIQUE (owner_id, request_key),
  FOREIGN KEY (owner_id) REFERENCES builda_ledger_heads(owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS builda_events_owner_date ON builda_events(owner_id, seq DESC);
CREATE TABLE IF NOT EXISTS builda_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO builda_schema_migrations(version) VALUES (1), (2) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS builda_catalog_categories (
  id UUID PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 128),
  normalized_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_id, id),
  UNIQUE(owner_id, normalized_name)
);
CREATE TABLE IF NOT EXISTS builda_catalog_products (
  id UUID PRIMARY KEY,
  owner_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_id UUID NOT NULL,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_id, id),
  UNIQUE(owner_id, product_name),
  FOREIGN KEY(owner_id, category_id)
    REFERENCES builda_catalog_categories(owner_id, id)
);
CREATE TABLE IF NOT EXISTS builda_catalog_prices (
  owner_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g','eighth','quarter','half','oz','qp','hp','p')),
  price_cents BIGINT NOT NULL CHECK (price_cents > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(owner_id, product_id, unit),
  FOREIGN KEY(owner_id, product_id)
    REFERENCES builda_catalog_products(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS builda_catalog_products_category
  ON builda_catalog_products(owner_id, category_id, archived, product_name);
