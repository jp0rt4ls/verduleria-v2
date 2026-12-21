// npx tsx db/scripts/backup.ts --out <archivo.json> [--schema public]
//
// Vuelca todas las tablas base de la app (no las vistas, como `stock_actual`,
// que se recalculan solas desde `movimientos_stock`) a un único JSON: datos +
// metadata de columnas, en un orden seguro para reinsertar (tablas
// referenciadas antes que las que las referencian, calculado desde las
// foreign keys reales del esquema, no una lista a mano que alguien se olvide
// de actualizar). Como los adjuntos (foto de ticket, firma del remito, etc.)
// viven en la propia tabla `adjuntos` (ver apps/api/src/storage.ts — Fase 1:
// bytea en la base, no Supabase Storage todavía), este mismo volcado ya
// incluye "la base y los adjuntos" que pide el paquete de S12 sin lógica
// aparte. El día que storage.ts pase a Supabase Storage/disco, este script
// hay que extenderlo para copiar también ese lugar (ver docs/backup.md).
//
// No usa pg_dump/pg_restore a propósito: son binarios externos que no están
// garantizados en todos los entornos donde puede vivir DATABASE_URL (Postgres
// local, Supabase, servidor propio) y no están instalados en esta máquina de
// desarrollo. Usa el mismo driver `pg` que ya usan schema.ts y seed.ts, así
// que corre en cualquier lado donde ya corre el resto del proyecto.
//
// No toca la base de ningún modo (solo SELECT): es seguro correrlo contra la
// base real en cualquier momento, incluida una prueba de restauración (ver
// restore.ts y scripts/backup.sh / scripts/restore.sh).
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
  let out: string | null = null;
  let schema = 'public';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--schema') schema = argv[++i];
  }
  if (!out) {
    throw new Error('Uso: tsx db/scripts/backup.ts --out <archivo.json> [--schema public]');
  }
  return { out, schema };
}

// Nombres de tabla salen siempre de information_schema (nunca de input del
// usuario), pero igual se citan entre comillas dobles por prolijidad SQL.
function ident(nombre: string): string {
  return `"${nombre.replace(/"/g, '""')}"`;
}

function tipoColumna(dataType: string): ColumnaInfo['tipo'] {
  if (dataType === 'bytea') return 'bytea';
  if (dataType === 'json' || dataType === 'jsonb') return 'json';
  return 'plain';
}

/** Orden seguro para restaurar: tabla referenciada antes que la que la referencia. */
function ordenarPorDependencias(tablas: string[], dependencias: Map<string, Set<string>>): string[] {
  const pendientes = new Set(tablas);
  const resueltas = new Set<string>();
  const orden: string[] = [];

  while (pendientes.size > 0) {
    let avanzo = false;
    for (const tabla of Array.from(pendientes)) {
      const deps = dependencias.get(tabla) ?? new Set();
      const listaParaEsta = Array.from(deps).every((d) => resueltas.has(d) || d === tabla);
      if (listaParaEsta) {
        orden.push(tabla);
        resueltas.add(tabla);
        pendientes.delete(tabla);
        avanzo = true;
      }
    }
    if (!avanzo) {
      // No debería pasar con este esquema (sin ciclos de FK), pero si
      // aparece uno, mejor no colgarse: se agregan alfabéticamente el resto
      // y se avisa, en vez de romper el backup.
      console.warn(
        `Aviso: dependencias circulares o no resueltas entre: ${Array.from(pendientes).join(', ')}. Se agregan al final en orden alfabético.`
      );
      orden.push(...Array.from(pendientes).sort());
      break;
    }
  }
  return orden;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Copiá .env.example a .env y completalo.');
  }
  const { out, schema } = parseArgs(process.argv.slice(2));

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`set search_path to ${ident(schema)}`);

  try {
    const { rows: tablasRows } = await client.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = $1 and table_type = 'BASE TABLE'
       order by table_name`,
      [schema]
    );
    const nombresTablas = tablasRows.map((r) => r.table_name);

    const { rows: fkRows } = await client.query<{ tabla: string; referenciada: string }>(
      `select tc.table_name as tabla, ccu.table_name as referenciada
       from information_schema.table_constraints tc
       join information_schema.constraint_column_usage ccu
         on tc.constraint_name = ccu.constraint_name and tc.table_schema = ccu.table_schema
       where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = $1`,
      [schema]
    );
    const dependencias = new Map<string, Set<string>>();
    for (const nombre of nombresTablas) dependencias.set(nombre, new Set());
    for (const fk of fkRows) {
      if (fk.tabla === fk.referenciada) continue; // auto-referencia, no bloquea orden
      dependencias.get(fk.tabla)?.add(fk.referenciada);
    }
    const orden = ordenarPorDependencias(nombresTablas, dependencias);

    console.log(`Volcando ${orden.length} tablas del schema "${schema}"...`);

    const tablas: TablaDump[] = [];
    for (const nombreTabla of orden) {
      const { rows: colRows } = await client.query<{ column_name: string; data_type: string }>(
        `select column_name, data_type from information_schema.columns
         where table_schema = $1 and table_name = $2
         order by ordinal_position`,
        [schema, nombreTabla]
      );
      const columnas: ColumnaInfo[] = colRows.map((c) => ({
        nombre: c.column_name,
        tipo: tipoColumna(c.data_type),
      }));

      const tieneId = columnas.some((c) => c.nombre === 'id');
      const { rows: filasCrudas } = await client.query(
        `select * from ${ident(nombreTabla)}${tieneId ? ' order by id' : ''}`
      );

      const filas = filasCrudas.map((fila) => {
        const filaSerializada: Record<string, unknown> = {};
        for (const col of columnas) {
          const valor = fila[col.nombre];
          if (valor !== null && col.tipo === 'bytea' && Buffer.isBuffer(valor)) {
            filaSerializada[col.nombre] = { __bytea_base64__: valor.toString('base64') };
          } else {
            filaSerializada[col.nombre] = valor;
          }
        }
        return filaSerializada;
      });

      console.log(`  - ${nombreTabla}: ${filas.length} filas`);
      tablas.push({ nombre: nombreTabla, columnas, filas });
    }

    const dump: Dump = {
      version: 1,
      generado_en: new Date().toISOString(),
      schema_origen: schema,
      tablas,
    };

    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(dump));
    const totalFilas = tablas.reduce((acc, t) => acc + t.filas.length, 0);
    console.log(`Listo: ${out} (${tablas.length} tablas, ${totalFilas} filas en total).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Error generando el backup:', err);
  process.exit(1);
});
