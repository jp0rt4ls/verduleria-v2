// npm run demo:generar
//
// Arma db/demo.sql: los datos inventados de la demo pública. No se conecta a
// ninguna base: levanta la API con la base en memoria (db/schema.sql +
// db/seed), simula un mes de trabajo usando la propia API (compras, envíos
// a los locales, ventas, merma, gastos y cierres de caja) y vuelca el
// resultado como INSERTs con fechas relativas a "hoy". Así la demo siempre
// muestra el último mes, sin importar cuándo se abra.
//
// Todo es azar con semilla fija: correrlo dos veces da los mismos datos.
import crypto from 'crypto';
import fs from 'fs';
import type { AddressInfo } from 'net';
import path from 'path';

process.env.PRUEBAS_EN_MEMORIA = '1';
process.env.SEED_PASSWORD = crypto.randomBytes(12).toString('hex');
delete process.env.DATABASE_URL;

const DIAS = 28;
const SALIDA = path.resolve(__dirname, '../demo.sql');

// Azar reproducible (mulberry32).
let semilla = 20261221;
function azar() {
  semilla |= 0;
  semilla = (semilla + 0x6d2b79f5) | 0;
  let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const entre = (a: number, b: number) => a + Math.floor(azar() * (b - a + 1));
const uno = <T>(xs: T[]): T => xs[Math.floor(azar() * xs.length)];
function varios<T>(xs: T[], n: number): T[] {
  const copia = [...xs];
  const out: T[] = [];
  while (out.length < n && copia.length) out.push(copia.splice(Math.floor(azar() * copia.length), 1)[0]);
  return out;
}

// Una imagen de 1x1 px: la foto del ticket es obligatoria en una compra.
const FOTO = {
  nombre: 'ticket.png',
  mime: 'image/png',
  datos_base64:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
};

async function main() {
  const { default: app } = await import('../../apps/api/src/app');
  const { pool } = await import('../../apps/api/src/db');

  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

  async function api<T = any>(token: string | null, metodo: string, ruta: string, cuerpo?: unknown): Promise<T> {
    const res = await fetch(base + ruta, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await res.text();
    if (!res.ok) throw new Error(`${metodo} ${ruta} → ${res.status}: ${texto}`);
    return (texto ? JSON.parse(texto) : undefined) as T;
  }

  const tokens: Record<string, string> = {};
  // Sesiones firmadas directamente (el login tiene freno por intentos).
  const { default: jwt } = await import('jsonwebtoken');
  const { secretoJWT } = await import('../../apps/api/src/middleware/auth');
  const { rows: usuarios } = await pool.query(
    `select id, nombre, email, rol, sucursal_id, token_version as tv, puede_vender_mayorista, paneles_venta
     from usuarios where activo`
  );
  for (const u of usuarios) {
    const { email, ...payload } = u;
    tokens[email] = jwt.sign(payload, secretoJWT(), { expiresIn: '1h' });
  }
  const t = (email: string) => tokens[`${email}@ejemplo.test`];
  const repartidor = usuarios.find((u: any) => u.rol === 'repartidor');
  const vendedoras = usuarios.filter((u: any) => u.rol === 'vendedora' && u.sucursal_id !== 1);

  const { rows: productos } = await pool.query(
    'select id, nombre, unidad_venta, factor_conversion::float as factor, precio_costo::float as costo from productos where activo'
  );
  const { rows: proveedores } = await pool.query('select id, mercado from proveedores');
  const locales = [2, 3, 4, 5];

  // Tablas con id: después de simular cada día, las filas nuevas se corren
  // hacia atrás en el calendario.
  const { rows: columnas } = await pool.query(
    `select c.table_name as tabla, c.column_name as columna, c.data_type as tipo
     from information_schema.columns c
     join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
     where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
       and c.data_type in ('date', 'timestamp with time zone')`
  );
  const { rows: conId } = await pool.query(
    `select table_name as tabla from information_schema.columns
     where table_schema = 'public' and column_name = 'id' and data_type = 'integer'`
  );
  const tablasConId = new Set(conId.map((r: any) => r.tabla));
  const fechasPorTabla = new Map<string, { columna: string; tipo: string }[]>();
  for (const c of columnas) {
    if (!tablasConId.has(c.tabla)) continue;
    fechasPorTabla.set(c.tabla, [...(fechasPorTabla.get(c.tabla) ?? []), c]);
  }

  async function maximos() {
    const m = new Map<string, number>();
    for (const tabla of fechasPorTabla.keys()) {
      const { rows } = await pool.query(`select coalesce(max(id), 0) as n from ${tabla}`);
      m.set(tabla, rows[0].n);
    }
    return m;
  }

  async function correrAtras(antes: Map<string, number>, dias: number) {
    if (dias === 0) return;
    for (const [tabla, cols] of fechasPorTabla) {
      const sets = cols.map(({ columna, tipo }) =>
        tipo === 'date'
          ? `${columna} = ${columna} - ${dias}`
          : // Mismo día corrido hacia atrás, a una hora de trabajo (7 a 20 h).
            `${columna} = (date_trunc('day', (${columna} - interval '${dias} days') at time zone 'America/Argentina/Buenos_Aires')
               + interval '7 hours' + ((id * 37) % 780) * interval '1 minute') at time zone 'America/Argentina/Buenos_Aires'`
      );
      await pool.query(`update ${tabla} set ${sets.join(', ')} where id > $1`, [antes.get(tabla)]);
    }
  }

  for (let dia = DIAS; dia >= 0; dia--) {
    const antes = await maximos();
    const hoy = new Date(Date.now() - dia * 86400000);
    const domingo = hoy.getDay() === 0;

    if (!domingo) {
      // Compra en el mercado: camionero carga, Admin valida, cajero descarga.
      for (const mercado of dia % 3 === 0 ? ['norte', 'sur'] : ['norte']) {
        const prov = uno(proveedores.filter((p: any) => p.mercado === mercado));
        const elegidos = varios(productos, entre(10, 16));
        const compra = await api(t('camionero'), 'POST', '/api/compras', {
          uuid_cliente: crypto.randomUUID(),
          mercado,
          proveedor_id: prov.id,
          forma_pago: azar() < 0.6 ? 'contado' : 'cuenta_corriente',
          renglones: elegidos.map((p: any) => ({
            producto_id: p.id,
            cantidad_compra: entre(3, 14),
            precio_unitario: Math.round((p.costo * (0.9 + azar() * 0.2)) / 100) * 100,
          })),
          foto: FOTO,
        });
        const compraId = compra.id ?? compra.compra?.id;
        const { rows: renglones } = await pool.query(
          'select id, cantidad_compra, precio_unitario from compras_renglones where compra_id = $1 order by id',
          [compraId]
        );
        await api(t('admin'), 'PUT', `/api/compras/${compraId}/validar`, {
          flete_total: entre(4, 9) * 5000,
          renglones: renglones.map((r: any) => ({
            id: r.id,
            cantidad_compra: Number(r.cantidad_compra),
            precio_validado: Number(r.precio_unitario) || 1000,
          })),
        });
        if (dia > 0 || azar() < 0.5) {
          await api(t('cajero'), 'PUT', `/api/compras/${compraId}/descarga`, {
            renglones: renglones.map((r: any) => ({
              id: r.id,
              cantidad_descargada: azar() < 0.9 ? Number(r.cantidad_compra) : Math.max(0, Number(r.cantidad_compra) - 1),
            })),
          });
        }
      }

      // Envíos de Casa Central a los locales.
      for (const destino of [2, 3, 4]) {
        const tr = await api(t('admin'), 'POST', '/api/transferencias', {
          destino_id: destino,
          repartidor_id: repartidor.id,
          renglones: varios(productos, entre(6, 10)).map((p: any) => ({
            producto_id: p.id,
            cantidad_bultos: entre(1, 4),
          })),
        });
        const id = tr.id ?? tr.transferencia?.id;
        if (dia === 0 && destino === 4) continue; // queda uno en camino hoy
        await api(t('repartidor'), 'PUT', `/api/transferencias/${id}/cargar`, {});
        const { rows: rs } = await pool.query(
          'select * from transferencias_renglones where transferencia_id = $1 order by id',
          [id]
        );
        await api(t('repartidor'), 'PUT', `/api/transferencias/${id}/recibir`, {
          renglones: rs.map((r: any) => ({
            id: r.id,
            cantidad_recibida: azar() < 0.93 ? Number(r.cantidad_enviada) : Math.max(0, Number(r.cantidad_enviada) - 1),
          })),
        });
      }
    }

    // Ventas en el mostrador de cada local.
    for (const v of vendedoras) {
      const token = tokens[v.email];
      const cantidad = dia === 0 ? entre(3, 7) : domingo ? entre(4, 8) : entre(9, 18);
      for (let i = 0; i < cantidad; i++) {
        await api(token, 'POST', '/api/ventas', {
          medio_pago: uno(['efectivo', 'efectivo', 'efectivo', 'transferencia', 'qr', 'tarjeta']),
          renglones: varios(productos, entre(1, 5)).map((p: any) => ({
            producto_id: p.id,
            cantidad: p.unidad_venta === 'kg' ? entre(1, 6) / 2 : entre(1, 3),
          })),
        });
      }
      // Merma de algunos días.
      if (azar() < 0.35) {
        const m = await api(token, 'POST', '/api/merma', {
          producto_id: uno(productos).id,
          cantidad: entre(1, 4),
          motivo: uno(['se_paso', 'se_paso', 'vino_mal', 'se_rompio']),
        });
        const enc = v.sucursal_id === 2 ? t('encargada') : t('admin');
        if (dia > 0) await api(enc, 'PUT', `/api/merma/${m.id ?? m.merma?.id}/confirmar`, {});
      }
      // Cierre de caja al final del día (hoy todavía no cerró nadie).
      if (dia > 0) {
        const res = await api(token, 'GET', '/api/cierres-caja/resumen-vendedora');
        const efectivo = Number(res.esperado_por_medio?.efectivo ?? 0);
        const diferencia = azar() < 0.8 ? 0 : uno([-500, -200, 300]);
        await api(token, 'POST', '/api/cierres-caja', {
          contado_efectivo: Math.max(0, efectivo + diferencia),
          observaciones: diferencia ? 'Faltó cambio' : undefined,
        });
      }
    }

    // Pagos a los puestos del mercado (lunes y jueves): se cancela casi
    // toda la deuda que tiene más de unos días.
    if (dia > 0 && (hoy.getDay() === 1 || hoy.getDay() === 4)) {
      const cuentas = await api(t('admin'), 'GET', '/api/cuentas-corrientes/proveedores');
      for (const c of Array.isArray(cuentas) ? cuentas : cuentas.proveedores ?? []) {
        const saldo = Number(c.saldo ?? 0);
        if (saldo > 50000) {
          await api(t('admin'), 'POST', `/api/cuentas-corrientes/proveedores/${c.id ?? c.proveedor_id}/pago`, {
            importe: Math.round((saldo * (0.7 + azar() * 0.25)) / 1000) * 1000,
            medio: azar() < 0.7 ? 'transferencia' : 'efectivo',
          });
        }
      }
    }

    // Gastos de la semana.
    if (hoy.getDay() === 1) {
      await api(t('admin'), 'POST', '/api/gastos', {
        tipo: 'variable',
        categoria: 'combustible',
        importe: entre(8, 14) * 10000,
        descripcion: 'Gasoil del camión',
      });
      await api(t('admin'), 'POST', '/api/gastos', {
        tipo: 'general',
        categoria: 'sueldos',
        importe: entre(18, 24) * 100000,
        descripcion: 'Adelantos de sueldo',
      });
    }
    if (dia === 20) {
      await api(t('admin'), 'POST', '/api/gastos', {
        tipo: 'general',
        categoria: 'alquiler',
        importe: 1500000,
        descripcion: 'Alquiler de los locales',
        sucursal_id: null,
      });
    }

    await correrAtras(antes, dia);
    process.stdout.write(`día -${dia} listo\n`);
  }

  servidor.close();

  // Los ingresos de la simulación no son parte de la demo.
  await pool.query('delete from auditoria_accesos');

  // Volcado: INSERTs con fechas relativas a hoy.
  const { rows: tablas } = await pool.query(
    `select table_name as tabla from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
  );
  const lineas: string[] = [
    '-- Datos inventados de la demo pública. Generado por db/scripts/generar-demo.ts.',
    '-- Las fechas son relativas al momento en que se carga: la demo siempre muestra el último mes.',
    'set session_replication_role = replica;',
  ];
  for (const { tabla } of tablas) {
    const { rows: cols } = await pool.query(
      `select column_name as columna, data_type as tipo from information_schema.columns
       where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`,
      [tabla]
    );
    const exprs = cols.map(({ columna, tipo }: any) => {
      const c = `"${columna}"`;
      if (tipo === 'date') return `case when ${c} is null then 'null' else format('(current_date - %s)', current_date - ${c}) end`;
      if (tipo === 'timestamp with time zone')
        return `case when ${c} is null then 'null' else format('(now() - interval ''%s seconds'')', round(extract(epoch from now() - ${c}))) end`;
      // En la demo no hay login: ningún usuario tiene contraseña.
      if (tabla === 'usuarios' && columna === 'password_hash') return `quote_literal('sin-acceso')`;
      return `quote_nullable(${c}::text)`;
    });
    const orden = cols.some((c: any) => c.columna === 'id') ? 'order by id' : '';
    const { rows } = await pool.query(`select concat_ws(', ', ${exprs.join(', ')}) as v from ${tabla} ${orden}`);
    if (!rows.length) continue;
    lineas.push('', `-- ${tabla}`, `delete from ${tabla};`);
    const nombres = cols.map((c: any) => `"${c.columna}"`).join(', ');
    for (let i = 0; i < rows.length; i += 200) {
      const bloque = rows.slice(i, i + 200).map((r: any) => `  (${r.v})`);
      lineas.push(`insert into ${tabla} (${nombres}) values\n${bloque.join(',\n')};`);
    }
    if (cols.some((c: any) => c.columna === 'id')) {
      lineas.push(
        `select setval(pg_get_serial_sequence('${tabla}', 'id'), greatest((select max(id) from ${tabla}), 1));`
      );
    }
  }
  lineas.push('', 'set session_replication_role = default;', '');
  fs.writeFileSync(SALIDA, lineas.join('\n'));
  console.log(`Listo: ${SALIDA}`);
  await (pool as any).end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
