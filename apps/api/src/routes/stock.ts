import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Todos los roles operativos pueden consultar el stock (S3): dueño/admin
// piden cualquier sucursal, el resto solo la propia.
const ROLES_STOCK = [
  'dueno',
  'admin',
  'cajero',
  'encargada',
  'vendedora',
  'repartidor',
  'camionero',
] as const;

// Ajuste manual (F1): solo Dueño/Admin, cualquier sucursal (incluido el
// depósito). Nunca se edita un movimiento existente: esto siempre inserta
// una fila nueva en movimientos_stock, igual que cualquier otro tipo.
const ROLES_AJUSTE = ['dueno', 'admin'] as const;

const ajusteSchema = z.object({
  sucursal_id: z.number().int().positive('Falta la sucursal'),
  producto_id: z.number().int().positive('Falta el producto'),
  cantidad: z.number().refine((v) => v !== 0, 'La cantidad no puede ser cero'),
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

// GET /api/stock?sucursal_id= — stock_actual con nombre de producto y unidad
// de venta. Muestra todos los productos activos (cantidad 0 si nunca tuvo
// movimientos en esa sucursal), no solo los que ya tienen fila en la vista.
router.get('/', requiereRol(...ROLES_STOCK), async (req, res) => {
  const esDuenoOAdmin = req.usuario!.rol === 'dueno' || req.usuario!.rol === 'admin';

  let sucursalId: number;
  if (esDuenoOAdmin) {
    const q = req.query.sucursal_id;
    if (typeof q !== 'string' || !q.trim()) {
      return res.status(400).json({ error: 'Falta sucursal_id' });
    }
    sucursalId = Number(q);
    if (!Number.isInteger(sucursalId)) {
      return res.status(400).json({ error: 'sucursal_id inválido' });
    }
  } else {
    if (req.usuario!.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    sucursalId = req.usuario!.sucursal_id;
  }

  try {
    const { rows } = await pool.query(
      `select p.id as producto_id, p.nombre as producto_nombre, p.unidad_venta,
              coalesce(sa.cantidad, 0) as cantidad
       from productos p
       left join stock_actual sa on sa.producto_id = p.id and sa.sucursal_id = $1
       where p.activo
       order by p.nombre`,
      [sucursalId]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error leyendo stock:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/stock/ajuste — Dueño/Admin cargan un ajuste manual (cantidad con
// signo, motivo obligatorio) en cualquier sucursal. Igual que cualquier otro
// movimiento: se inserta una fila nueva, nunca se toca una existente.
// referencia_tipo/referencia_id son NOT NULL en movimientos_stock y acá no
// hay una fila "padre" (a diferencia de una compra o una merma), así que el
// movimiento se referencia a sí mismo: se inserta y después se completa
// referencia_id con su propio id.
router.post('/ajuste', requiereRol(...ROLES_AJUSTE), async (req, res) => {
  const parsed = ajusteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const sucursalRes = await pool.query('select id from sucursales where id = $1', [
      d.sucursal_id,
    ]);
    if (!sucursalRes.rows[0]) {
      return res.status(400).json({ error: 'La sucursal no existe' });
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

    const insertRes = await pool.query<{ id: number }>(
      `insert into movimientos_stock
         (tipo, sucursal_id, producto_id, cantidad, usuario_id, referencia_tipo, referencia_id, motivo)
       values ('ajuste_manual', $1, $2, $3, $4, 'ajuste_manual', 0, $5)
       returning id`,
      [d.sucursal_id, d.producto_id, d.cantidad, usuarioId, d.motivo]
    );
    const id = insertRes.rows[0].id;
    await pool.query('update movimientos_stock set referencia_id = $1 where id = $1', [id]);

    const { rows } = await pool.query(
      `select ms.id, ms.sucursal_id, ms.producto_id, ms.cantidad, ms.motivo, ms.fecha_hora,
              p.nombre as producto_nombre, p.unidad_venta, u.nombre as usuario_nombre
       from movimientos_stock ms
       join productos p on p.id = ms.producto_id
       join usuarios u on u.id = ms.usuario_id
       where ms.id = $1`,
      [id]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Error registrando ajuste manual:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/stock/ajustes?sucursal_id= — últimos ajustes manuales de esa
// sucursal, para que Dueño/Admin vean qué se cargó y quién lo hizo.
router.get('/ajustes', requiereRol(...ROLES_AJUSTE), async (req, res) => {
  const q = req.query.sucursal_id;
  if (typeof q !== 'string' || !q.trim()) {
    return res.status(400).json({ error: 'Falta sucursal_id' });
  }
  const sucursalId = Number(q);
  if (!Number.isInteger(sucursalId)) {
    return res.status(400).json({ error: 'sucursal_id inválido' });
  }

  try {
    const { rows } = await pool.query(
      `select ms.id, ms.cantidad, ms.motivo, ms.fecha_hora,
              p.nombre as producto_nombre, p.unidad_venta, u.nombre as usuario_nombre
       from movimientos_stock ms
       join productos p on p.id = ms.producto_id
       join usuarios u on u.id = ms.usuario_id
       where ms.tipo = 'ajuste_manual' and ms.sucursal_id = $1
       order by ms.fecha_hora desc, ms.id desc
       limit 20`,
      [sucursalId]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando ajustes manuales:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
