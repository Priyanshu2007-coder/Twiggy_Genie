import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Missing DATABASE_URL');
  process.exit(1);
}

const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false }
});

await client.connect();
const res = await client.query(`
  SELECT column_name, data_type
  FROM information_schema.columns
  WHERE table_name = 'carts'
    AND column_name = 'budget_is_explicit'
`);
console.log(res.rows);
await client.end();
