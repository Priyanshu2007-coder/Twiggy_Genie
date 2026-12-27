import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool } from '../src/config/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.resolve(here, '../src/db/schema.sql');
try {
  const sql = await readFile(schemaPath, 'utf8');
  await pool.query(sql);
  console.log('Database schema applied successfully.');
} catch (error) {
  console.error('Database schema setup failed:', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
