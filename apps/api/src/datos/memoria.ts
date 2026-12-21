// Base Postgres en memoria (PGlite) con la misma forma que un Pool de `pg`,
// para que las rutas no cambien: query(), connect() y release().
// Se usa solo cuando no hay DATABASE_URL (demo pública y pruebas).
import fs from 'fs';
import path from 'path';
import { PGlite, Mutex, types } from '@electric-sql/pglite';
import { cargarSemilla } from './semilla';

const RAIZ = path.resolve(__dirname, '../../../..');

// Mismas conversiones que hace `pg` por defecto, así el front recibe lo mismo:
// numeric y bigint como texto, date como Date local.
const conversiones = {
  [types.NUMERIC]: (x: string) => x,
  [types.INT8]: (x: string) => x,
  [types.DATE]: (x: string) => new Date(`${x}T00:00:00`),
};

type Resultado = { rows: any[]; rowCount: number; fields: { name: string }[] };

function adaptar(r: { rows: any[]; affectedRows?: number; fields: { name: string }[] }): Resultado {
  return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length, fields: r.fields };
}

function textoDe(q: string | { text: string; values?: unknown[] }, valores?: unknown[]) {
  return typeof q === 'string' ? { text: q, values: valores } : { text: q.text, values: q.values ?? valores };
}

export function crearPoolEnMemoria({ demo }: { demo: boolean }) {
  let base: Promise<PGlite> | null = null;
  const turnos = new Mutex();

  function abrir(): Promise<PGlite> {
    if (!base) {
      base = (async () => {
        const db = new PGlite({ parsers: conversiones });
        await db.exec(fs.readFileSync(path.join(RAIZ, 'db/schema.sql'), 'utf-8'));
        if (demo) {
          await db.exec(fs.readFileSync(path.join(RAIZ, 'db/demo.sql'), 'utf-8'));
        } else {
          await cargarSemilla(
            { query: async (t: string, v?: unknown[]) => adaptar(await db.query(t, v)) },
            process.env.SEED_PASSWORD
          );
        }
        return db;
      })();
    }
    return base;
  }

  async function consultar(db: PGlite, q: string | { text: string; values?: unknown[] }, v?: unknown[]) {
    const { text, values } = textoDe(q, v);
    // Varias sentencias juntas (sin parámetros) van por exec, igual que en pg.
    if (!values?.length && text.trim().replace(/;\s*$/, '').includes(';')) {
      const res = await db.exec(text);
      return adaptar(res[res.length - 1] ?? { rows: [], fields: [] });
    }
    return adaptar(await db.query(text, values as any[]));
  }

  return {
    async query(q: string | { text: string; values?: unknown[] }, v?: unknown[]) {
      return consultar(await abrir(), q, v);
    },
    // Una transacción por vez: PGlite tiene una sola conexión.
    async connect() {
      const db = await abrir();
      const liberar = await turnos.acquire();
      let suelto = false;
      return {
        query: (q: string | { text: string; values?: unknown[] }, v?: unknown[]) => consultar(db, q, v),
        release() {
          if (!suelto) {
            suelto = true;
            liberar();
          }
        },
      };
    },
    async end() {
      if (base) await (await base).close();
    },
    on() {
      return this;
    },
  };
}
