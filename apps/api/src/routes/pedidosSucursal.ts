import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Arma el pedido la Encargada de la sucursal; Admin/Dueño lo revisan, ajustan
// cantidades y confirman. Ninguno de los dos borra ni anula acá — el paquete
// no lo pide (el pedido no mueve stock ni plata por sí mismo).
const ROLES_ARMAR = ['encargada'] as const;
const ROLES_CONFIRMAR = ['dueno', 'admin'] as const;
const ROLES_LECTURA = ['encargada', 'dueno', 'admin'] as const;

const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad: z.number().positive('La cantidad tiene que ser mayor a cero'),
  unidad: z.string().trim().min(1, 'Falta la unidad'),
  observacion: z.string().trim().max(500).nullable().optional(),
});

const crearPedidoSchema = z.object({
  observaciones: z.string().trim().max(1000).nullable().optional(),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

const confirmarRenglonSchema = z.object({
  id: z.number().int().positive(),
  cantidad: z.number().positive('La cantidad tiene que ser mayor a cero'),
});
const confirmarSchema = z.object({
  renglones: z.array(confirmarRenglonSchema).min(1, 'Agregá al menos un renglón'),
});

interface PedidoFila {
  id: number;
  numero: string;
  sucursal_id: number;
  fecha: string;
  pedido_por: number;
  estado: string;
  confirmado_por: number | null;
  confirmado_en: string | null;
  observaciones: string | null;
  creado_en: string;
}

async function construirDetalle(pedido: PedidoFila) {
  const [renglones, personas, transferencia] = await Promise.all([
    pool.query(
      `select r.id, r.producto_id, p.nombre as producto_nombre, p.unidad_venta, p.unidad_compra,
              r.cantidad, r.unidad, r.observacion
       from pedidos_sucursal_renglones r
       join productos p on p.id = r.producto_id
       where r.pedido_id = $1
       order by r.id`,
      [pedido.id]
    ),
    pool.query(
      `select s.nombre as sucursal_nombre, u1.nombre as pedido_por_nombre,
              u2.nombre as confirmado_por_nombre
       from sucursales s
       join usuarios u1 on u1.id = $2
       left join usuarios u2 on u2.id = $3
       where s.id = $1`,
      [pedido.sucursal_id, pedido.pedido_por, pedido.confirmado_por]
    ),
    // S5: si ya se preparó una transferencia para este pedido, el front no
    // ofrece "Preparar" de nuevo (el índice único de db/schema.sql es la
    // garantía real; esto es solo para no mostrar un botón que va a fallar).
    pool.query<{ id: number }>('select id from transferencias where pedido_id = $1', [pedido.id]),
  ]);
  return {
    ...pedido,
    sucursal_nombre: personas.rows[0]?.sucursal_nombre ?? null,
    pedido_por_nombre: personas.rows[0]?.pedido_por_nombre ?? null,
    confirmado_por_nombre: personas.rows[0]?.confirmado_por_nombre ?? null,
    renglones: renglones.rows,
    transferencia_id: transferencia.rows[0]?.id ?? null,
  };
}

// Correlativo por año, mismo patrón que listas_compra.numero_orden (R1):
// un candado (pg_advisory_xact_lock) evita que dos pedidos armados casi
// juntos saquen el mismo número.
async function generarNumero(client: PoolClient, fecha: string): Promise<string> {
  const anio = fecha.slice(0, 4);
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`pedidos_sucursal_${anio}`]);
  const { rows } = await client.query<{ numero: string }>(
    `select numero from pedidos_sucursal where numero like $1 order by numero desc limit 1`,
    [`PED-${anio}-%`]
  );
  const ultimo = rows[0]?.numero;
  const siguiente = ultimo ? Number(ultimo.slice(-4)) + 1 : 1;
  return `PED-${anio}-${String(siguiente).padStart(4, '0')}`;
}

async function idDeposito(): Promise<number | null> {
  const { rows } = await pool.query<{ id: number }>(
    "select id from sucursales where es_central = true limit 1"
  );
  return rows[0]?.id ?? null;
}

// GET /api/pedidos-sucursal/stock-deposito — productos activos con su stock
// en el depósito Casa Central, para que la Encargada vea qué hay disponible
// antes de pedir. Mismo criterio de "stock por sucursal" que GET /api/stock,
// pero fijo al depósito (la Encargada no puede consultar stock de otra
// sucursal por esa ruta).
router.get('/stock-deposito', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const depositoId = await idDeposito();
    if (!depositoId) {
      return res.status(500).json({ error: 'No hay una sucursal marcada como Central' });
    }
    const { rows } = await pool.query(
      `select p.id as producto_id, p.nombre as producto_nombre, p.unidad_venta,
              coalesce(sa.cantidad, 0) as cantidad
       from productos p
       left join stock_actual sa on sa.producto_id = p.id and sa.sucursal_id = $1
       where p.activo
       order by p.nombre`,
      [depositoId]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error leyendo stock del depósito:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/pedidos-sucursal — Encargada arma el pedido para su propia
// sucursal (siempre sale del JWT, nunca del body, mismo criterio que "Se
// tira" en merma.ts).
router.post('/', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const parsed = crearPedidoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await client.query('select id from productos where id = any($1::int[])', [
      productoIds,
    ]);
    if (productosRes.rows.length !== productoIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }

    const fechaHoy = new Date().toISOString().slice(0, 10);
    const numero = await generarNumero(client, fechaHoy);

    const pedidoRes = await client.query<PedidoFila>(
      `insert into pedidos_sucursal (numero, sucursal_id, pedido_por, observaciones)
       values ($1, $2, $3, $4)
       returning *`,
      [numero, usuario.sucursal_id, usuario.id, d.observaciones ?? null]
    );
    const pedido = pedidoRes.rows[0];

    for (const r of d.renglones) {
      await client.query(
        `insert into pedidos_sucursal_renglones (pedido_id, producto_id, cantidad, unidad, observacion)
         values ($1, $2, $3, $4, $5)`,
        [pedido.id, r.producto_id, r.cantidad, r.unidad, r.observacion ?? null]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(await construirDetalle(pedido));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creando pedido de sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// GET /api/pedidos-sucursal?estado=&sucursal_id= — Encargada: solo los de su
// sucursal (ignora sucursal_id si lo manda). Dueño/admin: todas las
// sucursales, con sucursal_id/estado opcionales.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const usuario = req.usuario!;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (usuario.rol === 'encargada') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`p.sucursal_id = $${valores.length}`);
  } else {
    const sq = req.query.sucursal_id;
    if (typeof sq === 'string' && sq.trim()) {
      const sucursalId = Number(sq);
      if (!Number.isInteger(sucursalId)) {
        return res.status(400).json({ error: 'sucursal_id inválido' });
      }
      valores.push(sucursalId);
      condiciones.push(`p.sucursal_id = $${valores.length}`);
    }
  }

  const estado = req.query.estado;
  if (typeof estado === 'string' && estado.trim()) {
    valores.push(estado);
    condiciones.push(`p.estado = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query<PedidoFila>(
      `select p.* from pedidos_sucursal p ${where} order by p.fecha desc, p.id desc`,
      valores
    );
    res.json(await Promise.all(rows.map((p) => construirDetalle(p))));
  } catch (err) {
    console.error('Error listando pedidos de sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/pedidos-sucursal/:id — Dueño/admin cualquiera; Encargada solo el
// de su sucursal.
router.get('/:id', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_sucursal where id = $1', [
      id,
    ]);
    const pedido = rows[0];
    if (!pedido) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (req.usuario!.rol === 'encargada' && pedido.sucursal_id !== req.usuario!.sucursal_id) {
      return res.status(403).json({ error: 'Ese pedido no es de tu sucursal' });
    }
    res.json(await construirDetalle(pedido));
  } catch (err) {
    console.error('Error leyendo el pedido de sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/pedidos-sucursal/:id/confirmar — Dueño/Admin, pueden corregir la
// cantidad de cada renglón antes de confirmar. Igual que al validar una
// compra (S3): hay que mandar todos los renglones del pedido, para que
// ninguno se pierda en silencio.
router.put('/:id/confirmar', requiereRol(...ROLES_CONFIRMAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = confirmarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pedidoRes = await client.query<PedidoFila>(
      'select * from pedidos_sucursal where id = $1 for update',
      [id]
    );
    const pedido = pedidoRes.rows[0];
    if (!pedido) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Este pedido ya fue confirmado' });
    }

    const renglonesRes = await client.query<{ id: number }>(
      'select id from pedidos_sucursal_renglones where pedido_id = $1',
      [id]
    );
    const idsActuales = new Set(renglonesRes.rows.map((r) => r.id));
    const idsBody = new Set(d.renglones.map((r) => r.id));
    const faltaAlguno =
      idsActuales.size !== idsBody.size || [...idsActuales].some((rid) => !idsBody.has(rid));
    if (faltaAlguno) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Mandá todos los renglones del pedido para confirmar' });
    }

    for (const r of d.renglones) {
      await client.query('update pedidos_sucursal_renglones set cantidad = $1 where id = $2', [
        r.cantidad,
        r.id,
      ]);
    }

    await client.query(
      `update pedidos_sucursal
       set estado = 'confirmado', confirmado_por = $1, confirmado_en = now()
       where id = $2`,
      [usuarioId, id]
    );

    await client.query('COMMIT');
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_sucursal where id = $1', [
      id,
    ]);
    res.json(await construirDetalle(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error confirmando pedido de sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
