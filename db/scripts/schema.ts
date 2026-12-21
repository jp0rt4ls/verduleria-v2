// npm run db:schema
// Aplica db/schema.sql contra DATABASE_URL. Idempotente (CREATE TABLE IF NOT EXISTS).
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Copiá .env.example a .env y completalo.');
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const sqlPath = path.resolve(__dirname, '../schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  console.log(`Aplicando ${path.relative(process.cwd(), sqlPath)}...`);
  await pool.query(sql);
  console.log('Esquema aplicado sin errores.');

  await pool.end();
}

main().catch((err) => {
  console.error('Error aplicando el esquema:', err);
  process.exit(1);
});
