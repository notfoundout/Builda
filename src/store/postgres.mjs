const INITIAL_SCHEMA = `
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
`;
import { ledgerKey, seal, unseal } from '../../builda-crypto.mjs';
import { replay, dayAt, BuildaError, correctionEdits } from '../../builda-engine.mjs';
import { rewardReview } from '../../builda-loyalty.mjs';

function cents(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(value)) throw new BuildaError('Enter a valid USD amount.');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function validateNewEvent(input, eventId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BuildaError('Invalid ledger event.');
  const event = structuredClone(input);
  const validateSale = (sale, fallbackOrderId) => {
    if (!sale || sale.kind !== 'sale') return;
    const received = cents(sale.received);
    const applied = sale.creditApplied == null || sale.creditApplied === '' ? 0 : cents(sale.creditApplied);
    if (received + applied !== cents(sale.amount))
      throw new BuildaError('New customer sales must be fully settled by cash and/or one customer credit.');
    sale.settled = true;
    if (typeof sale.orderId !== 'string' || !sale.orderId.trim()) {
      sale.orderId = fallbackOrderId;
      sale.closeOrder = true;
    }
  };
  if (['refund', 'returnStock'].includes(event.kind))
    throw new BuildaError('New refund and physical-return records are disabled; issue customer credit instead.');
  if (event.kind === 'sale') validateSale(event, eventId);
  if (event.kind === 'customer' && (typeof event.customerId !== 'string' || !event.customerId.trim()))
    throw new BuildaError('New customer records require an immutable customer ID.');
  if (event.kind === 'correct' || event.kind === 'correctGroup') {
    for (const edit of correctionEdits(event)) {
      if (edit.replacement && ['refund', 'returnStock'].includes(edit.replacement.kind))
        throw new BuildaError('Corrections cannot introduce refunds or physical returns.');
      if (edit.replacement && ['creditIssue', 'creditAdjustment', 'rewardIssue', 'rewardValueApproved', 'loyaltyAdjustment'].includes(edit.replacement.kind))
        throw new BuildaError('Credit and loyalty liability events must be appended directly with their dedicated commands.');
      if (edit.replacement?.kind === 'sale') validateSale(edit.replacement, edit.target);
      if (edit.replacement?.kind === 'customer' &&
        (typeof edit.replacement.customerId !== 'string' || !edit.replacement.customerId.trim()))
        throw new BuildaError('Corrected customer records require an immutable customer ID.');
    }
  }
  return event;
}

export class PostgresStore {
  constructor(pool, secret) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required.');
    this.pool = pool;
    this.secret = secret;
  }

  async migrate() {
    await this.pool.query(INITIAL_SCHEMA);
  }

  async getCatalog(ownerId, client = this.pool) {
    const owner = String(ownerId);
    const categoriesResult = await client.query(
      'SELECT id, name FROM builda_catalog_categories WHERE owner_id=$1 ORDER BY lower(name), name',
      [owner],
    );
    const productsResult = await client.query(
      `SELECT p.id, p.product_name AS name, p.category_id AS "categoryId",
              c.name AS "categoryName", p.archived
       FROM builda_catalog_products p
       JOIN builda_catalog_categories c
         ON c.owner_id=p.owner_id AND c.id=p.category_id
       WHERE p.owner_id=$1
       ORDER BY lower(c.name), lower(p.product_name), p.product_name`,
      [owner],
    );
    const pricesResult = await client.query(
      `SELECT product_id AS "productId", unit, price_cents AS "priceCents"
       FROM builda_catalog_prices WHERE owner_id=$1 ORDER BY product_id, unit`,
      [owner],
    );
    const prices = new Map();
    for (const row of pricesResult.rows) {
      if (!prices.has(row.productId)) prices.set(row.productId, []);
      prices.get(row.productId).push({ unit: row.unit, priceCents: Number(row.priceCents) });
    }
    return {
      categories: categoriesResult.rows,
      products: productsResult.rows.map((row) => ({
        ...row,
        archived: Boolean(row.archived),
        prices: prices.get(row.id) ?? [],
      })),
    };
  }

  async createCatalogCategory(ownerId, value) {
    const owner = String(ownerId);
    const name = String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 128) throw new BuildaError('Category name must be 1–128 characters.');
    const normalized = name.toLocaleLowerCase('en-US');
    const id = crypto.randomUUID();
    const result = await this.pool.query(
      `INSERT INTO builda_catalog_categories(id, owner_id, name, normalized_name)
       VALUES($1,$2,$3,$4) ON CONFLICT(owner_id, normalized_name) DO NOTHING
       RETURNING id, name`,
      [id, owner, name, normalized],
    );
    if (!result.rowCount) throw new BuildaError('That category already exists.');
    return result.rows[0];
  }

  async renameCatalogCategory(ownerId, oldValue, newValue) {
    const owner = String(ownerId);
    const oldName = String(oldValue ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    const newName = String(newValue ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!oldName || !newName || newName.length > 128) throw new BuildaError('Enter valid old and new category names.');
    const result = await this.pool.query(
      `UPDATE builda_catalog_categories
       SET name=$3, normalized_name=$4
       WHERE owner_id=$1 AND normalized_name=$2
       RETURNING id, name`,
      [owner, oldName.toLocaleLowerCase('en-US'), newName, newName.toLocaleLowerCase('en-US')],
    );
    if (!result.rowCount) throw new BuildaError('Category not found or the new name is already in use.');
    return result.rows[0];
  }

  async registerCatalogProduct(ownerId, productValue, categoryValue) {
    const owner = String(ownerId);
    const productName = String(productValue ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    const categoryName = String(categoryValue ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!productName || !categoryName) throw new BuildaError('A product and category are required.');
    const { state } = await this.state(owner);
    const canonicalProduct = state.products.find((product) =>
      product.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US') ===
      productName.toLocaleLowerCase('en-US'));
    if (!canonicalProduct)
      throw new BuildaError('Create the financial inventory product before adding it to the catalog.');
    const category = await this.pool.query(
      'SELECT id FROM builda_catalog_categories WHERE owner_id=$1 AND normalized_name=$2',
      [owner, categoryName.toLocaleLowerCase('en-US')],
    );
    if (!category.rowCount) throw new BuildaError('Category not found. Create it with /category first.');
    const id = crypto.randomUUID();
    const result = await this.pool.query(
      `INSERT INTO builda_catalog_products(id, owner_id, product_name, category_id)
       VALUES($1,$2,$3,$4)
       ON CONFLICT(owner_id, product_name) DO UPDATE
         SET category_id=EXCLUDED.category_id, updated_at=NOW()
       RETURNING id, product_name AS name, category_id AS "categoryId"`,
      [id, owner, canonicalProduct.name, category.rows[0].id],
    );
    return result.rows[0];
  }

  async setCatalogPrice(ownerId, productValue, unit, amount) {
    const owner = String(ownerId);
    const allowed = ['g', 'eighth', 'quarter', 'half', 'oz', 'qp', 'hp', 'p'];
    if (!allowed.includes(unit)) throw new BuildaError('Choose g, eighth, quarter, half, oz, qp, hp or p.');
    const priceCents = cents(amount);
    if (priceCents <= 0) throw new BuildaError('Catalog prices must be greater than zero.');
    const product = await this.pool.query(
      'SELECT id FROM builda_catalog_products WHERE owner_id=$1 AND lower(product_name)=lower($2)',
      [owner, String(productValue ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ')],
    );
    if (!product.rowCount) throw new BuildaError('Catalog product not found. Categorize it first.');
    await this.pool.query(
      `INSERT INTO builda_catalog_prices(owner_id, product_id, unit, price_cents)
       VALUES($1,$2,$3,$4)
       ON CONFLICT(owner_id, product_id, unit) DO UPDATE
         SET price_cents=EXCLUDED.price_cents, updated_at=NOW()`,
      [owner, product.rows[0].id, unit, priceCents],
    );
    return { productId: product.rows[0].id, unit, priceCents };
  }

  async setCatalogArchived(ownerId, productId, archived) {
    const result = await this.pool.query(
      `UPDATE builda_catalog_products SET archived=$3, updated_at=NOW()
       WHERE owner_id=$1 AND id=$2 RETURNING id, archived`,
      [String(ownerId), productId, Boolean(archived)],
    );
    if (!result.rowCount) throw new BuildaError('Catalog product not found.');
    return result.rows[0];
  }

  async events(ownerId, client = this.pool) {
    const { rows } = await client.query(
      'SELECT owner_id, seq, id, created, event FROM builda_events WHERE owner_id=$1 ORDER BY seq ASC',
      [String(ownerId)],
    );
    const key = await ledgerKey(this.secret);
    return Promise.all(rows.map(async (row) => ({
      seq: Number(row.seq),
      id: row.id,
      created: Number(row.created),
      event: await unseal(key, { admin: row.owner_id, id: row.id, created: Number(row.created), event: row.event }),
    })));
  }

  async state(ownerId, today = dayAt(Date.now())) {
    const rows = await this.events(ownerId);
    const head = await this.pool.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1', [String(ownerId)]);
    const revision = Number(head.rows[0]?.revision ?? 0);
    if (revision !== rows.length) throw new Error('Ledger revision does not match its event history.');
    const state = replay(rows, today);
    return { version: revision, state, rows };
  }

  async append(ownerId, event, { requestKey = crypto.randomUUID(), id = crypto.randomUUID(), created = Date.now() } = {}) {
    const owner = String(ownerId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING',
        [owner],
      );
      const head = await client.query(
        'SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',
        [owner],
      );
      const duplicate = await client.query(
        'SELECT seq,id FROM builda_events WHERE owner_id=$1 AND request_key=$2',
        [owner, requestKey],
      );
      if (duplicate.rowCount) {
        await client.query('COMMIT');
        return { duplicate: true, seq: Number(duplicate.rows[0].seq), id: duplicate.rows[0].id };
      }
      const seq = Number(head.rows[0].revision) + 1;
      const current = await this.events(owner, client);
      if (current.length !== Number(head.rows[0].revision)) throw new Error('Ledger revision does not match its event history.');
      const validatedEvent = validateNewEvent(event, id);
      const today = dayAt(Date.now());
      if (validatedEvent.kind === 'rewardValueApproved') {
        if (validatedEvent.date !== today) throw new BuildaError('Fixed reward-value approval must be recorded on the current business date.');
        const currentState = replay(current, today);
        if (currentState.rewardValue !== null) throw new BuildaError('The fixed reward value has already been approved and cannot be changed.');
        const review = rewardReview(currentState, today);
        const proposed = cents(validatedEvent.amount);
        if (review.recommendedMaximum === null || proposed > review.recommendedMaximum)
          throw new BuildaError('Reward value exceeds available evidence or the evidence-based financial ceiling. Run /rewardreview.');
      }
      const candidate = { seq, id, created, event: validatedEvent };
      replay([...current, candidate], today);
      const key = await ledgerKey(this.secret);
      const encrypted = await seal(key, { admin: owner, id, created }, validatedEvent);
      await client.query(
        'INSERT INTO builda_events(owner_id,seq,id,created,request_key,event) VALUES($1,$2,$3,$4,$5,$6)',
        [owner, seq, id, created, requestKey, encrypted],
      );
      await client.query(
        'UPDATE builda_ledger_heads SET revision=$2,updated_at=NOW() WHERE owner_id=$1',
        [owner, seq],
      );
      await client.query('COMMIT');
      return { duplicate: false, seq, id };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error instanceof BuildaError) throw error;
      throw error;
    } finally {
      client.release();
    }
  }

  async backup(ownerId) {
    const owner = String(ownerId);
    const { rows } = await this.pool.query(
      'SELECT seq,id,created,event FROM builda_events WHERE owner_id=$1 ORDER BY seq',
      [owner],
    );
    const head = await this.pool.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1', [owner]);
    const revision = Number(head.rows[0]?.revision ?? 0);
    if (revision !== rows.length) throw new Error('Ledger revision does not match its event history.');
    const catalog = await this.getCatalog(owner);
    const catalogId = crypto.randomUUID();
    const catalogCreated = Date.now();
    const key = await ledgerKey(this.secret);
    const encryptedCatalog = await seal(key, { admin: owner, id: catalogId, created: catalogCreated }, {
      kind: 'catalogSnapshot',
      catalog,
    });
    return {
      format: 'builda-encrypted-ledger-v1',
      ownerId: owner,
      revision,
      exportedAt: new Date().toISOString(),
      events: rows.map((r) => ({ seq: Number(r.seq), id: r.id, created: Number(r.created), event: r.event })),
      catalog: { id: catalogId, created: catalogCreated, event: encryptedCatalog },
    };
  }

  async restore(ownerId, backup) {
    const owner = String(ownerId);
    if (!backup || backup.format !== 'builda-encrypted-ledger-v1' || backup.ownerId !== owner || !Array.isArray(backup.events) || Number(backup.revision) !== backup.events.length)
      throw new Error('Backup format, revision or owner does not match this account.');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING', [owner]);
      const head = await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE', [owner]);
      if (Number(head.rows[0].revision) !== 0) throw new Error('Restore requires an empty Builda ledger.');
      const key = await ledgerKey(this.secret);
      const decoded = [];
      for (const row of backup.events) {
        if (typeof row.event !== 'string' || !row.event.startsWith('v1.')) throw new Error('Restore requires authenticated encrypted event records.');
        const event = await unseal(key, { admin: owner, id: row.id, created: Number(row.created), event: row.event });
        decoded.push({ seq: Number(row.seq), id: row.id, created: Number(row.created), event });
      }
      replay(decoded, dayAt(Date.now()));
      let catalogSnapshot = null;
      if (backup.catalog) {
        if (typeof backup.catalog.event !== 'string' || !backup.catalog.event.startsWith('v1.'))
          throw new Error('Catalog backup is not authenticated and encrypted.');
        const snapshot = await unseal(key, {
          admin: owner,
          id: backup.catalog.id,
          created: Number(backup.catalog.created),
          event: backup.catalog.event,
        });
        if (snapshot?.kind !== 'catalogSnapshot' || !snapshot.catalog ||
            !Array.isArray(snapshot.catalog.categories) || !Array.isArray(snapshot.catalog.products))
          throw new Error('Catalog backup contents are invalid.');
        catalogSnapshot = snapshot.catalog;
      }
      let expected = 1;
      for (const row of backup.events) {
        if (Number(row.seq) !== expected++) throw new Error('Backup sequence is incomplete or out of order.');
        await client.query(
          'INSERT INTO builda_events(owner_id,seq,id,created,request_key,event) VALUES($1,$2,$3,$4,NULL,$5)',
          [owner, row.seq, row.id, row.created, row.event],
        );
      }
      await client.query('UPDATE builda_ledger_heads SET revision=$2,updated_at=NOW() WHERE owner_id=$1', [owner, backup.events.length]);
      if (catalogSnapshot) {
        const existingCatalog = await client.query(
          `SELECT
             (SELECT COUNT(*) FROM builda_catalog_categories WHERE owner_id=$1) AS categories,
             (SELECT COUNT(*) FROM builda_catalog_products WHERE owner_id=$1) AS products`,
          [owner],
        );
        if (Number(existingCatalog.rows[0].categories) || Number(existingCatalog.rows[0].products))
          throw new Error('Restore requires an empty product catalog.');
        for (const category of catalogSnapshot.categories) {
          await client.query(
            `INSERT INTO builda_catalog_categories(id, owner_id, name, normalized_name)
             VALUES($1,$2,$3,$4)`,
            [category.id, owner, category.name, String(category.name).normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')],
          );
        }
        for (const product of catalogSnapshot.products) {
          await client.query(
            `INSERT INTO builda_catalog_products(id, owner_id, product_name, category_id, archived)
             VALUES($1,$2,$3,$4,$5)`,
            [product.id, owner, product.name, product.categoryId, Boolean(product.archived)],
          );
          for (const price of product.prices ?? []) {
            await client.query(
              `INSERT INTO builda_catalog_prices(owner_id, product_id, unit, price_cents)
               VALUES($1,$2,$3,$4)`,
              [owner, product.id, price.unit, Number(price.priceCents)],
            );
          }
        }
      }
      await client.query('COMMIT');
      return { restored: backup.events.length };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function createPool(connectionString) {
  const { Pool } = await import('pg');
  return new Pool({
    connectionString,
    max: 3,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: true },
  });
}
