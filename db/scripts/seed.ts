// npm run db:seed
// Carga db/seed/*.json en el Postgres de DATABASE_URL (idempotente).
// Las contraseñas de los usuarios de ejemplo salen de SEED_PASSWORD; si no
// está definida, quedan con una contraseña al azar (nadie puede entrar).
import dotenv from 'dotenv';
import path from 'path';
import { Pool } from 'pg';
import { cargarSemilla } from '../../apps/api/src/datos/semilla';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Copiá .env.example a .env y completalo.');
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  if (!process.env.SEED_PASSWORD) {
    console.log('SEED_PASSWORD no está definida: los usuarios quedan con una contraseña al azar.');
  }
  await cargarSemilla(pool, process.env.SEED_PASSWORD, console.log);
  console.log('Seed cargado sin errores.');
  await pool.end();
}

main().catch((err) => {
  console.error('Error cargando el seed:', err);
  process.exit(1);
});
