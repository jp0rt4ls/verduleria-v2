import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

const ROLES_CONTEO = ['encargada', 'dueno', 'admin'] as const;

const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad_fisica: z.number().nonnegative('La cantidad física no puede ser negativa'),
});

const conteoSchema = z.object({
  sucursal_id: z.number().int().positive('Falta la sucursal'),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

function redondear(valor: number): number {
  return Math.round(valor * 100) / 100;
}

// POST /api/conteos — Encargada (siempre de su propia sucursal, la que
// manda en el body se ignora), Dueño o Admin (cualquier sucursal). Por cada
// renglón lee stock_actual (0 si nunca hubo movimientos), calcula la
// diferencia contra cantidad_fisica y, si es distinta de cero, genera un
// movimiento_stock `ajuste_conteo` con esa diferencia (signo incluido) y
// referencia_tipo = 'conteo'. Siempre deja una fila en conteos_stock por
// renglón, haya o no diferencia.
router.post('/', requiereRol(...ROLES_CONTEO), async (req, res) => {
  const parsed = conteoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;

  let sucursalId = d.sucursal_id;
  if (usuario.rol === 'encargada') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    sucursalId = usuario.sucursal_id;
  }

  const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const productosRes = await client.query('select id from productos where id = any($1::int[])', [
      productoIds,
    ]);
    if (productosRes.rows.length !== productoIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }

    const resultado: unknown[] = [];
    for (const r of d.renglones) {
      const stockRes = await client.query<{ cantidad: string }>(
        'select cantidad from stock_actual where sucursal_id = $1 and producto_id = $2',
        [sucursalId, r.producto_id]
      );
      const teorica = Number(stockRes.rows[0]?.cantidad ?? 0);
      const diferencia = redondear(r.cantidad_fisica - teorica);

      const conteoRes = await client.query(
        `insert into conteos_stock
           (sucursal_id, producto_id, cantidad_teorica, cantidad_fisica, diferencia, usuario_id)
         values ($1, $2, $3, $4, $5, $6)
         returning *`,
        [sucursalId, r.producto_id, teorica, r.cantidad_fisica, diferencia, usuario.id]
      );
      const conteo = conteoRes.rows[0];

      if (diferencia !== 0) {
        const movRes = await client.query<{ id: number }>(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, usuario_id, referencia_tipo, referencia_id)
           values ('ajuste_conteo', $1, $2, $3, $4, 'conteo', $5)
           returning id`,
          [sucursalId, r.producto_id, diferencia, usuario.id, conteo.id]
        );
        await client.query('update conteos_stock set movimiento_id = $1 where id = $2', [
          movRes.rows[0].id,
          conteo.id,
        ]);
        conteo.movimiento_id = movRes.rows[0].id;
      }
      resultado.push(conteo);
    }

    await client.query('COMMIT');
    res.status(201).json(resultado);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error registrando conteo:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
