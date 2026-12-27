import pg from 'pg';

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

await client.connect();
await client.query(`
  ALTER TABLE carts
  ADD COLUMN IF NOT EXISTS budget_is_explicit BOOLEAN NOT NULL DEFAULT FALSE
`);
const res = await client.query(`
  SELECT column_name, data_type
  FROM information_schema.columns
  WHERE table_name = 'carts'
    AND column_name = 'budget_is_explicit'
`);
console.log(res.rows);
await client.end();
