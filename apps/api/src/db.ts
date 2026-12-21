import './env';
import { Pool } from 'pg';
import { crearPoolEnMemoria } from './datos/memoria';

// Sin DATABASE_URL la API usa una base Postgres en memoria (PGlite):
// - MODO_DEMO: carga db/schema.sql y los datos inventados de db/demo.sql,
//   no tiene login real y rechaza toda escritura (ver app.ts).
// - PRUEBAS_EN_MEMORIA=1: carga el esquema y db/seed para correr las pruebas
//   sin instalar Postgres.
// Con DATABASE_URL se conecta a un Postgres de verdad, como siempre.
export const EN_MEMORIA = !process.env.DATABASE_URL;
export const MODO_DEMO = EN_MEMORIA && process.env.PRUEBAS_EN_MEMORIA !== '1';

export const pool: Pool = EN_MEMORIA
  ? (crearPoolEnMemoria({ demo: MODO_DEMO }) as unknown as Pool)
  : new Pool({ connectionString: process.env.DATABASE_URL });
