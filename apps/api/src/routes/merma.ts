import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Vendedora y Encargada cargan "Se tira", queda pendiente. Dueño/Admin
// también (F1): en cualquier sucursal (incluido el depósito), pero la de
// ellos nace confirmada — no tienen encargada arriba que se la confirme.
// Encargada, Dueño y Admin la confirman o rechazan. Dueño/Admin también leen
// todo para el tablero. F7 · Punto 1: el mayorista ya no es un rol aparte
// (es un permiso de la Vendedora), así que ya cae dentro de 'vendedora'.
const ROLES_CARGAR = ['vendedora', 'encargada', 'dueno', 'admin'] as const;
// C1: Cajero lee todas (solo lectura, "Registros del día" de /caja), cae en
// la misma rama general que Dueño/Admin (sucursal_id opcional).
const ROLES_LECTURA = ['vendedora', 'encargada', 'dueno', 'admin', 'cajero'] as const;
const ROLES_RESOLVER = ['encargada', 'dueno', 'admin'] as const;
const ROLES_SEMANA = ['dueno', 'admin'] as const;

const registrarSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto'),
  cantidad: z.number().positive('La cantidad tiene que ser mayor a cero'),
  motivo: z.enum(['se_paso', 'vino_mal', 'se_rompio'], {
    errorMap: () => ({ message: 'El motivo tiene que ser se_paso, vino_mal o se_rompio' }),
  }),
  // Solo lo usan Dueño/Admin: Vendedora/Encargada siempre cargan en la suya
  // (sale del JWT, nunca del body). Ver POST / más abajo.
  sucursal_id: z.number().int().positive().optional(),
});

interface MermaFila {
  id: number;
  sucursal_id: number;
  producto_id: number;
  cantidad: string;
  motivo: string;
  cargado_por: number;
  fecha_hora: string;
  estado: string;
  confirmado_por: number | null;
  confirmado_en: string | null;
  movimiento_id: number | null;
  creado_en: string;
}

async function conProducto(fila: MermaFila) {
  const { rows } = await pool.query(
    `select m.*, p.nombre as producto_nombre, p.unidad_venta,
            s.nombre as sucursal_nombre, u.nombre as cargado_por_nombre
     from merma m
     join productos p on p.id = m.producto_id
     join sucursales s on s.id = m.sucursal_id
     join usuarios u on u.id = m.cargado_por
     where m.id = $1`,
    [fila.id]
  );
  return rows[0];
}

// Genera el movimiento_stock `merma` (cantidad negativa, precio_unitario =
// productos.precio_costo / factor_conversion) para una fila de merma
// `pendiente` y la deja `confirmada`. Usada por PUT /:id/confirmar (la
// confirma otra persona después) y por POST / cuando la carga Dueño/Admin
// (nace confirmada, no hay encargada arriba que se la confirme). Siempre
// dentro de una transacción que ya tiene la fila bloqueada con `for update`.
async function confirmarMermaEnTransaccion(
  client: PoolClient,
  merma: MermaFila,
  usuarioId: number
): Promise<void> {
  const productoRes = await client.query<{ precio_costo: string; factor_conversion: string }>(
    'select precio_costo, factor_conversion from productos where id = $1',
    [merma.producto_id]
  );
  const producto = productoRes.rows[0];
  const precioUnitario = Number(producto.precio_costo) / Number(producto.factor_conversion);

  const movRes = await client.query<{ id: number }>(
    `insert into movimientos_stock
       (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
     values ('merma', $1, $2, $3, $4, $5, 'merma', $6)
     returning id`,
    [merma.sucursal_id, merma.producto_id, -Number(merma.cantidad), precioUnitario, usuarioId, merma.id]
  );

  await client.query(
    `update merma
     set estado = 'confirmada', confirmado_por = $1, confirmado_en = now(), movimiento_id = $2
     where id = $3`,
    [usuarioId, movRes.rows[0].id, merma.id]
  );
}

// POST /api/merma — Vendedora o Encargada registran "Se tira": la sucursal
// sale siempre del usuario logueado (JWT), nunca del body, y queda
// `pendiente` hasta que alguien con permiso la confirme o la rechace.
// Dueño/Admin (F1): eligen la sucursal en el body (cualquiera, incluido el
// depósito) y la merma nace `confirmada` directamente, en la misma
// transacción que genera su movimiento de stock.
router.post('/', requiereRol(...ROLES_CARGAR), async (req, res) => {
  const parsed = registrarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;
  const esDuenoOAdmin = usuario.rol === 'dueno' || usuario.rol === 'admin';

  let sucursalId: number;
  if (esDuenoOAdmin) {
    if (!d.sucursal_id) {
      return res.status(400).json({ error: 'Falta la sucursal' });
    }
    sucursalId = d.sucursal_id;
  } else {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    sucursalId = usuario.sucursal_id;
  }

  try {
    if (esDuenoOAdmin) {
      const sucursalRes = await pool.query('select id from sucursales where id = $1', [
        sucursalId,
      ]);
      if (!sucursalRes.rows[0]) {
        return res.status(400).json({ error: 'La sucursal no existe' });
      }
    }

    const productoRes = await pool.query('select id, activo from productos where id = $1', [
      d.producto_id,
    ]);
    const producto = productoRes.rows[0];
    if (!producto) {
      return res.status(400).json({ error: 'El producto no existe' });
    }
    if (!producto.activo) {
      return res.status(400).json({ error: 'El producto no está activo' });
    }

    if (!esDuenoOAdmin) {
      const { rows } = await pool.query<MermaFila>(
        `insert into merma (sucursal_id, producto_id, cantidad, motivo, cargado_por, estado)
         values ($1, $2, $3, $4, $5, 'pendiente')
         returning *`,
        [sucursalId, d.producto_id, d.cantidad, d.motivo, usuario.id]
      );
      return res.status(201).json(await conProducto(rows[0]));
    }

    const client = await pool.connect();
    let mermaId: number;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<MermaFila>(
        `insert into merma (sucursal_id, producto_id, cantidad, motivo, cargado_por, estado)
         values ($1, $2, $3, $4, $5, 'pendiente')
         returning *`,
        [sucursalId, d.producto_id, d.cantidad, d.motivo, usuario.id]
      );
      mermaId = rows[0].id;
      await confirmarMermaEnTransaccion(client, rows[0], usuario.id);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const { rows: finalRows } = await pool.query<MermaFila>('select * from merma where id = $1', [
      mermaId,
    ]);
    res.status(201).json(await conProducto(finalRows[0]));
  } catch (err) {
    console.error('Error registrando merma:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/merma?estado=&sucursal_id= — Vendedora: solo las suyas del día
// (sucursal y usuario propios, fecha de hoy, sin importar qué mande en la
// query). Encargada: todas las de su sucursal (cualquier día), con `estado`
// opcional. Dueño/admin: todas, con `estado` y `sucursal_id` opcionales.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const usuario = req.usuario!;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (usuario.rol === 'vendedora') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`m.sucursal_id = $${valores.length}`);
    valores.push(usuario.id);
    condiciones.push(`m.cargado_por = $${valores.length}`);
    condiciones.push(`m.fecha_hora::date = current_date`);
  } else if (usuario.rol === 'encargada') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`m.sucursal_id = $${valores.length}`);
  } else {
    const sq = req.query.sucursal_id;
    if (typeof sq === 'string' && sq.trim()) {
      const sucursalId = Number(sq);
      if (!Number.isInteger(sucursalId)) {
        return res.status(400).json({ error: 'sucursal_id inválido' });
      }
      valores.push(sucursalId);
      condiciones.push(`m.sucursal_id = $${valores.length}`);
    }
    // C1: fecha opcional (Registros del día de /caja filtra por día).
    const fq = req.query.fecha;
    if (typeof fq === 'string' && fq.trim()) {
      valores.push(fq);
      condiciones.push(`m.fecha_hora::date = $${valores.length}`);
    }
  }

  const estado = req.query.estado;
  if (typeof estado === 'string' && estado.trim()) {
    valores.push(estado);
    condiciones.push(`m.estado = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query(
      `select m.*, p.nombre as producto_nombre, p.unidad_venta,
              s.nombre as sucursal_nombre, u.nombre as cargado_por_nombre
       from merma m
       join productos p on p.id = m.producto_id
       join sucursales s on s.id = m.sucursal_id
       join usuarios u on u.id = m.cargado_por
       ${where}
       order by m.fecha_hora desc, m.id desc`,
      valores
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando merma:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/merma/semana?sucursal_id= — Dueño/admin: merma confirmada de los
// últimos 7 días (por la fecha del movimiento de stock que generó), agrupada
// por producto: cantidad, importe = Σ cantidad × precio_unitario del
// movimiento (costo por unidad de venta), ordenada por importe. `sucursal_id`
// opcional filtra a una sola sucursal; sin él, es de todas.
router.get('/semana', requiereRol(...ROLES_SEMANA), async (req, res) => {
  const condiciones = [`m.estado = 'confirmada'`, `ms.fecha_hora >= now() - interval '7 days'`];
  const valores: unknown[] = [];

  const sq = req.query.sucursal_id;
  if (typeof sq === 'string' && sq.trim()) {
    const sucursalId = Number(sq);
    if (!Number.isInteger(sucursalId)) {
      return res.status(400).json({ error: 'sucursal_id inválido' });
    }
    valores.push(sucursalId);
    condiciones.push(`m.sucursal_id = $${valores.length}`);
  }

  try {
    const { rows } = await pool.query(
      `select p.id as producto_id, p.nombre as producto_nombre, p.unidad_venta,
              sum(m.cantidad) as cantidad,
              sum(m.cantidad * ms.precio_unitario) as importe
       from merma m
       join movimientos_stock ms on ms.id = m.movimiento_id
       join productos p on p.id = m.producto_id
       where ${condiciones.join(' and ')}
       group by p.id, p.nombre, p.unidad_venta
       order by importe desc`,
      valores
    );
    const total = rows.reduce((acc, r) => acc + Number(r.importe), 0);
    res.json({ productos: rows, total });
  } catch (err) {
    console.error('Error calculando merma de la semana:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/merma/:id/confirmar — Encargada de esa sucursal, Dueño o Admin.
// En una transacción: genera el movimiento_stock `merma` (cantidad negativa,
// precio_unitario = productos.precio_costo / factor_conversion, o sea el
// costo por unidad de venta) y guarda su id en la fila de merma.
router.put('/:id/confirmar', requiereRol(...ROLES_RESOLVER), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const usuario = req.usuario!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const mermaRes = await client.query<MermaFila>('select * from merma where id = $1 for update', [
      id,
    ]);
    const merma = mermaRes.rows[0];
    if (!merma) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Merma no encontrada' });
    }
    if (usuario.rol === 'encargada' && merma.sucursal_id !== usuario.sucursal_id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'No podés confirmar merma de otra sucursal' });
    }
    if (merma.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Esta merma ya fue resuelta' });
    }

    await confirmarMermaEnTransaccion(client, merma, usuario.id);

    await client.query('COMMIT');
    const { rows } = await pool.query<MermaFila>('select * from merma where id = $1', [id]);
    res.json(await conProducto(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error confirmando merma:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// PUT /api/merma/:id/rechazar — mismos roles que confirmar. Solo cambia el
// estado: no genera movimiento de stock ni toca nada más.
router.put('/:id/rechazar', requiereRol(...ROLES_RESOLVER), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const usuario = req.usuario!;

  try {
    const mermaRes = await pool.query<MermaFila>('select * from merma where id = $1', [id]);
    const merma = mermaRes.rows[0];
    if (!merma) {
      return res.status(404).json({ error: 'Merma no encontrada' });
    }
    if (usuario.rol === 'encargada' && merma.sucursal_id !== usuario.sucursal_id) {
      return res.status(403).json({ error: 'No podés rechazar merma de otra sucursal' });
    }
    if (merma.estado !== 'pendiente') {
      return res.status(400).json({ error: 'Esta merma ya fue resuelta' });
    }

    await pool.query(
      `update merma set estado = 'rechazada', confirmado_por = $1, confirmado_en = now() where id = $2`,
      [usuario.id, id]
    );
    const { rows } = await pool.query<MermaFila>('select * from merma where id = $1', [id]);
    res.json(await conProducto(rows[0]));
  } catch (err) {
    console.error('Error rechazando merma:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
