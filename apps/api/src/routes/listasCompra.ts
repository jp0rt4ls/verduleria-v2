import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// La arma Admin/Dueño; el camionero solo lee la suya (GET /pendientes y
// GET /:id, esta última también para dueño/admin).
const ROLES_ARMAR = ['dueno', 'admin'] as const;

const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad_pedida: z.number().positive('La cantidad tiene que ser mayor a cero'),
  unidad: z.string().trim().min(1, 'Falta la unidad'),
});

// F3 [#34]: anular una lista `armada` (nunca se llegó a enviar al camionero)
// o cerrar a mano una `en_curso` (el camionero la tenía pero Admin la da de
// baja sin que se convierta en compra) — motivo siempre obligatorio, nunca
// se borra.
const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

const crearListaSchema = z.object({
  mercado: z.enum(['norte', 'sur', 'central'], {
    errorMap: () => ({ message: 'El mercado tiene que ser norte, sur o central' }),
  }),
  camionero_id: z.number().int().positive('Falta el camionero'),
  fecha: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')
    .optional(),
  observaciones: z.string().trim().max(1000).nullable().optional(),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

interface ListaFila {
  id: number;
  numero_orden: string;
  fecha: string;
  mercado: string;
  camionero_id: number;
  armada_por: number;
  estado: string;
  observaciones: string | null;
  creado_en: string;
  anulada: boolean;
  motivo_anulacion: string | null;
  anulada_por: number | null;
  anulada_en: string | null;
}

async function construirDetalle(lista: ListaFila) {
  const [renglones, personas] = await Promise.all([
    pool.query(
      `select r.id, r.producto_id, p.nombre as producto_nombre, r.cantidad_pedida, r.unidad,
              r.cantidad_comprada, r.comprado, r.observacion
       from listas_compra_renglones r
       join productos p on p.id = r.producto_id
       where r.lista_id = $1
       order by r.id`,
      [lista.id]
    ),
    pool.query(
      `select u1.nombre as camionero_nombre, u2.nombre as armada_por_nombre
       from usuarios u1, usuarios u2
       where u1.id = $1 and u2.id = $2`,
      [lista.camionero_id, lista.armada_por]
    ),
  ]);
  return {
    ...lista,
    camionero_nombre: personas.rows[0]?.camionero_nombre ?? null,
    armada_por_nombre: personas.rows[0]?.armada_por_nombre ?? null,
    renglones: renglones.rows,
  };
}

// Correlativo por año, con un candado (pg_advisory_xact_lock) para que dos
// listas creadas casi juntas no saquen el mismo número.
async function generarNumeroOrden(client: PoolClient, fecha: string): Promise<string> {
  const anio = fecha.slice(0, 4);
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`listas_compra_orden_${anio}`]);
  const { rows } = await client.query<{ numero_orden: string }>(
    `select numero_orden from listas_compra where numero_orden like $1 order by numero_orden desc limit 1`,
    [`OC-${anio}-%`]
  );
  const ultimo = rows[0]?.numero_orden;
  const siguiente = ultimo ? Number(ultimo.slice(-4)) + 1 : 1;
  return `OC-${anio}-${String(siguiente).padStart(4, '0')}`;
}

// POST /api/listas-compra — Admin/Dueño arma la lista: mercado, camionero,
// fecha (hoy por defecto) y renglones (producto, cantidad, unidad de compra).
router.post('/', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const parsed = crearListaSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;
  const fecha = d.fecha ?? new Date().toISOString().slice(0, 10);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const camioneroRes = await client.query<{ id: number; rol: string }>(
      'select id, rol from usuarios where id = $1 and activo',
      [d.camionero_id]
    );
    if (!camioneroRes.rows[0] || camioneroRes.rows[0].rol !== 'camionero') {
      await client.query('ROLLBACK');
      return res
        .status(400)
        .json({ error: 'El camionero elegido no existe o no está activo' });
    }

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await client.query('select id from productos where id = any($1::int[])', [
      productoIds,
    ]);
    if (productosRes.rows.length !== productoIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }

    const numeroOrden = await generarNumeroOrden(client, fecha);

    const listaRes = await client.query<ListaFila>(
      `insert into listas_compra (numero_orden, fecha, mercado, camionero_id, armada_por, observaciones)
       values ($1, $2, $3, $4, $5, $6)
       returning *`,
      [numeroOrden, fecha, d.mercado, d.camionero_id, usuarioId, d.observaciones ?? null]
    );
    const lista = listaRes.rows[0];

    for (const r of d.renglones) {
      await client.query(
        `insert into listas_compra_renglones (lista_id, producto_id, cantidad_pedida, unidad)
         values ($1, $2, $3, $4)`,
        [lista.id, r.producto_id, r.cantidad_pedida, r.unidad]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(await construirDetalle(lista));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creando lista de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// GET /api/listas-compra?camionero_id=&mercado=&estado=&fecha= — Admin/Dueño,
// para la pantalla "Lista de compra" (historial + ver "no conseguido").
router.get('/', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const { camionero_id, mercado, estado, fecha } = req.query;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (typeof camionero_id === 'string' && camionero_id) {
    valores.push(Number(camionero_id));
    condiciones.push(`l.camionero_id = $${valores.length}`);
  }
  if (typeof mercado === 'string' && mercado) {
    valores.push(mercado);
    condiciones.push(`l.mercado = $${valores.length}`);
  }
  if (typeof estado === 'string' && estado) {
    valores.push(estado);
    condiciones.push(`l.estado = $${valores.length}`);
  }
  if (typeof fecha === 'string' && fecha) {
    valores.push(fecha);
    condiciones.push(`l.fecha = $${valores.length}`);
  }
  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query<ListaFila>(
      `select l.* from listas_compra l ${where} order by l.fecha desc, l.id desc`,
      valores
    );
    res.json(await Promise.all(rows.map((l) => construirDetalle(l))));
  } catch (err) {
    console.error('Error listando listas de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/listas-compra/ultima?camionero_id=&mercado= — Admin/Dueño, para
// "Repetir última" (solo lee, no crea nada).
router.get('/ultima', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const { camionero_id, mercado } = req.query;
  if (typeof camionero_id !== 'string' || !camionero_id.trim()) {
    return res.status(400).json({ error: 'Falta camionero_id' });
  }
  const condiciones = ['l.camionero_id = $1'];
  const valores: unknown[] = [Number(camionero_id)];
  if (typeof mercado === 'string' && mercado) {
    valores.push(mercado);
    condiciones.push(`l.mercado = $${valores.length}`);
  }

  try {
    const { rows } = await pool.query<ListaFila>(
      `select l.* from listas_compra l where ${condiciones.join(' and ')}
       order by l.fecha desc, l.id desc limit 1`,
      valores
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Todavía no hay ninguna lista para repetir' });
    }
    res.json(await construirDetalle(rows[0]));
  } catch (err) {
    console.error('Error buscando la última lista de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/listas-compra/pendientes — Camionero: sus listas sin cerrar
// (armada / en_curso). El primer GET pasa las que estén "armada" a
// "en_curso" (el camionero ya la vio y está trabajando en ella). F3 [#34]:
// una lista anulada o cerrada a mano por Admin deja de aparecer acá — el
// camionero "deja de verla", aunque la fila entera sigue existiendo.
router.get('/pendientes', requiereRol('camionero'), async (req, res) => {
  const usuarioId = req.usuario!.id;
  try {
    await pool.query(
      `update listas_compra set estado = 'en_curso' where camionero_id = $1 and estado = 'armada' and not anulada`,
      [usuarioId]
    );
    const { rows } = await pool.query<ListaFila>(
      `select * from listas_compra
       where camionero_id = $1 and estado in ('armada', 'en_curso') and not anulada
       order by fecha, id`,
      [usuarioId]
    );
    res.json(await Promise.all(rows.map((l) => construirDetalle(l))));
  } catch (err) {
    console.error('Error listando listas de compra pendientes:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/listas-compra/:id/anular — Admin/Dueño: anula una lista `armada`
// (todavía no la vio el camionero de verdad, nunca se envió una compra desde
// ella). Motivo obligatorio; nunca se borra, solo queda marcada.
router.put('/:id/anular', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const { rows } = await pool.query<ListaFila>('select * from listas_compra where id = $1', [id]);
    const lista = rows[0];
    if (!lista) {
      return res.status(404).json({ error: 'Lista no encontrada' });
    }
    if (lista.anulada) {
      return res.status(400).json({ error: 'Esa lista ya está anulada' });
    }
    if (lista.estado !== 'armada') {
      return res
        .status(400)
        .json({ error: 'Solo se puede anular una lista todavía en estado armada (usá "Cerrar" para una en curso)' });
    }
    await pool.query(
      `update listas_compra
       set anulada = true, motivo_anulacion = $1, anulada_por = $2, anulada_en = now()
       where id = $3`,
      [parsed.data.motivo, usuarioId, id]
    );
    const { rows: finalRows } = await pool.query<ListaFila>('select * from listas_compra where id = $1', [id]);
    res.json(await construirDetalle(finalRows[0]));
  } catch (err) {
    console.error('Error anulando lista de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/listas-compra/:id/cerrar — Admin/Dueño: cierra a mano una lista
// `en_curso` (el camionero la tenía, pero se da de baja sin convertirla en
// una compra real). Motivo obligatorio; marca `anulada` además de pasar el
// estado a `cerrada`, para distinguirla en el historial de un cierre normal
// (el que hace POST /api/compras cuando el camionero envía la compra).
router.put('/:id/cerrar', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const { rows } = await pool.query<ListaFila>('select * from listas_compra where id = $1', [id]);
    const lista = rows[0];
    if (!lista) {
      return res.status(404).json({ error: 'Lista no encontrada' });
    }
    if (lista.anulada) {
      return res.status(400).json({ error: 'Esa lista ya está anulada' });
    }
    if (lista.estado !== 'en_curso') {
      return res
        .status(400)
        .json({ error: 'Solo se puede cerrar a mano una lista en curso (usá "Anular" para una armada)' });
    }
    await pool.query(
      `update listas_compra
       set estado = 'cerrada', anulada = true, motivo_anulacion = $1, anulada_por = $2, anulada_en = now()
       where id = $3`,
      [parsed.data.motivo, usuarioId, id]
    );
    const { rows: finalRows } = await pool.query<ListaFila>('select * from listas_compra where id = $1', [id]);
    res.json(await construirDetalle(finalRows[0]));
  } catch (err) {
    console.error('Error cerrando lista de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/listas-compra/:id — detalle. Dueño/Admin cualquiera; Camionero
// solo la propia.
router.get('/:id', requiereRol('dueno', 'admin', 'camionero'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<ListaFila>('select * from listas_compra where id = $1', [id]);
    const lista = rows[0];
    if (!lista) {
      return res.status(404).json({ error: 'Lista no encontrada' });
    }
    if (req.usuario!.rol === 'camionero' && lista.camionero_id !== req.usuario!.id) {
      return res.status(403).json({ error: 'Esa lista no es tuya' });
    }
    res.json(await construirDetalle(lista));
  } catch (err) {
    console.error('Error leyendo la lista de compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
