// npx tsx db/scripts/restore.ts --in <archivo.json> [--schema public] [--confirmo-produccion]
//
// Restaura un JSON generado por backup.ts. Aplica primero db/schema.sql
// (mismo contenido que usa `npm run db:schema`) contra el schema destino, así
// que una base "vacía de verdad" (sin ninguna tabla) también sirve de punto
// de partida — no hace falta correr `npm run db:schema` antes a mano.
//
// Seguridad: restaurar sobre `public` (la base real de la app) borra los
// datos existentes de cada tabla antes de insertar los del backup. Por eso,
// contra `public` este script exige el flag `--confirmo-produccion` (que
// scripts/restore.sh solo pasa después de que la persona escribió "CONFIRMO"
// a mano). Contra cualquier otro schema (una base de prueba, un schema
// temporal creado y destruido por quien prueba la restauración) no hace
// falta: es justamente el lugar pensado para probar sin arriesgar nada real.
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

interface ColumnaInfo {
  nombre: string;
  tipo: 'bytea' | 'json' | 'plain';
}

interface TablaDump {
  nombre: string;
  columnas: ColumnaInfo[];
  filas: Record<string, unknown>[];
}

interface Dump {
  version: 1;
  generado_en: string;
  schema_origen: string;
  tablas: TablaDump[];
}

function parseArgs(argv: string[]) {
  let in_: string | null = null;
  let schema = 'public';
  let confirmoProduccion = false;
  let databaseUrl: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--in') in_ = argv[++i];
    else if (argv[i] === '--schema') schema = argv[++i];
    else if (argv[i] === '--confirmo-produccion') confirmoProduccion = true;
    else if (argv[i] === '--database-url') databaseUrl = argv[++i];
  }
  if (!in_) {
    throw new Error(
      'Uso: tsx db/scripts/restore.ts --in <archivo.json> [--schema public] [--confirmo-produccion]'
    );
  }
  return { in: in_, schema, confirmoProduccion, databaseUrl };
}

function ident(nombre: string): string {
  return `"${nombre.replace(/"/g, '""')}"`;
}

async function main() {
  const { in: archivoIn, schema, confirmoProduccion, databaseUrl } = parseArgs(process.argv.slice(2));
  const connectionString = databaseUrl ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Falta DATABASE_URL. Copiá .env.example a .env y completalo (o pasá --database-url).');
  }
  if (schema === 'public' && !confirmoProduccion) {
    throw new Error(
      'Restaurar sobre el schema "public" (la base real) requiere --confirmo-produccion. ' +
        'Usá scripts/restore.sh, que pide confirmación explícita antes de pasar ese flag.'
    );
  }

  const dump: Dump = JSON.parse(fs.readFileSync(archivoIn, 'utf-8'));
  if (dump.version !== 1) {
    throw new Error(`Versión de backup no soportada: ${dump.version}`);
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    if (schema !== 'public') {
      await client.query(`create schema if not exists ${ident(schema)}`);
    }
    await client.query(`set search_path to ${ident(schema)}`);

    console.log(`Aplicando esquema en schema "${schema}"...`);
    const sqlEsquema = fs.readFileSync(path.resolve(__dirname, '../schema.sql'), 'utf-8');
    await client.query(sqlEsquema);

    console.log(`Restaurando ${dump.tablas.length} tablas (generadas el ${dump.generado_en})...`);

    // Se borra en orden inverso (hijas antes que padres) para no chocar con
    // foreign keys; se inserta en el orden del dump (padres antes que hijas).
    await client.query('begin');
    try {
      for (const tabla of [...dump.tablas].reverse()) {
        await client.query(`delete from ${ident(tabla.nombre)}`);
      }

      for (const tabla of dump.tablas) {
        for (const fila of tabla.filas) {
          const columnas = tabla.columnas.map((c) => c.nombre);
          const valores = tabla.columnas.map((col) => {
            const valor = fila[col.nombre];
            if (valor === null || valor === undefined) return null;
            if (col.tipo === 'bytea') {
              const v = valor as { __bytea_base64__: string };
              return Buffer.from(v.__bytea_base64__, 'base64');
            }
            if (col.tipo === 'json') {
              return JSON.stringify(valor);
            }
            return valor as unknown;
          });
          const placeholders = columnas.map((_, i) => `$${i + 1}`).join(', ');
          await client.query(
            `insert into ${ident(tabla.nombre)} (${columnas.map(ident).join(', ')}) values (${placeholders})`,
            valores
          );
        }
        const tieneId = tabla.columnas.some((c) => c.nombre === 'id');
        if (tieneId) {
          await client.query(
            `select setval(
               pg_get_serial_sequence('${tabla.nombre}', 'id'),
               greatest((select max(id) from ${ident(tabla.nombre)}), 1)
             )`
          );
        }
        console.log(`  - ${tabla.nombre}: ${tabla.filas.length} filas restauradas`);
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    }

    const totalFilas = dump.tablas.reduce((acc, t) => acc + t.filas.length, 0);
    console.log(`Listo: ${dump.tablas.length} tablas, ${totalFilas} filas restauradas en schema "${schema}".`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Error restaurando el backup:', err);
  process.exit(1);
});
