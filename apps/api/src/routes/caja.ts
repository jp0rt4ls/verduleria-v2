import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';
import { idCentral, registrarCajaMovimiento } from '../caja';
import { guardar as guardarAdjunto } from '../storage';

const router = Router();

// S9 — Caja Central: retiro del dueño (aparte de cobros/pagos, que viven en
// cuentas-corrientes.ts, y de gastos, que siguen en gastos.ts) y el listado
// general de movimientos. Mismos roles que el resto de la carga de caja.
const ROLES_LECTURA = ['dueno', 'admin', 'cajero'] as const;
const ROLES_CARGA = ['dueno', 'admin', 'cajero'] as const;
const ROLES_ANULAR = ['dueno', 'admin'] as const;

const MAX_COMPROBANTE_BYTES = 3 * 1024 * 1024;

const retiroSchema = z.object({
  importe: z.number().positive('El importe tiene que ser mayor a cero'),
  medio: z.enum(['efectivo', 'transferencia', 'tarjeta', 'qr'], {
    errorMap: () => ({ message: 'Medio de pago inválido' }),
  }),
  descripcion: z.string().trim().max(500).nullable().optional(),
  comprobante: z
    .object({
      nombre: z.string().trim().min(1),
      mime: z.string().trim().min(1),
      datos_base64: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

// GET /api/caja/movimientos?desde=&hasta=&categoria=&tipo= — todo lo que
// pasó por Caja Central: cobros, pagos, gastos y retiros (los tres primeros
// generados desde sus propias rutas, ver routes/cuentasCorrientes.ts y
// routes/gastos.ts). Sin filtros, trae los últimos 200.
router.get('/movimientos', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  const desde = req.query.desde;
  if (typeof desde === 'string' && desde.trim()) {
    valores.push(desde);
    condiciones.push(`m.fecha_hora::date >= $${valores.length}`);
  }
  const hasta = req.query.hasta;
  if (typeof hasta === 'string' && hasta.trim()) {
    valores.push(hasta);
    condiciones.push(`m.fecha_hora::date <= $${valores.length}`);
  }
  const categoria = req.query.categoria;
  if (typeof categoria === 'string' && categoria.trim()) {
    valores.push(categoria);
    condiciones.push(`m.categoria = $${valores.length}`);
  }
  const tipo = req.query.tipo;
  if (typeof tipo === 'string' && tipo.trim()) {
    valores.push(tipo);
    condiciones.push(`m.tipo = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query(
      `select m.*, s.nombre as sucursal_nombre, u.nombre as usuario_nombre
       from caja_movimientos m
       left join sucursales s on s.id = m.sucursal_id
       join usuarios u on u.id = m.usuario_id
       ${where}
       order by m.fecha_hora desc, m.id desc
       limit 200`,
      valores
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando movimientos de caja:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/caja/retiro — retiro del dueño, separado de cobros/pagos/gastos
// (docs/negocio.md § Cajero: "retiros del dueño separados"). No tiene una
// fila "padre": no hay cuenta corriente ni gasto detrás, es un egreso directo
// de caja con comprobante opcional.
router.post('/retiro', requiereRol(...ROLES_CARGA), async (req, res) => {
  const parsed = retiroSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  let comprobanteBuffer: Buffer | null = null;
  if (d.comprobante) {
    if (!d.comprobante.mime.startsWith('image/')) {
      return res.status(400).json({ error: 'El comprobante tiene que ser una imagen' });
    }
    try {
      comprobanteBuffer = Buffer.from(d.comprobante.datos_base64, 'base64');
    } catch {
      return res.status(400).json({ error: 'El comprobante no es válido' });
    }
    if (comprobanteBuffer.length === 0 || comprobanteBuffer.length > MAX_COMPROBANTE_BYTES) {
      return res.status(400).json({ error: 'El comprobante no puede pesar más de 3 MB' });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const idRes = await client.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('caja_movimientos', 'id')) as nextval`
    );
    const movimientoId = Number(idRes.rows[0].nextval);

    let comprobanteAdjuntoId: number | null = null;
    if (comprobanteBuffer && d.comprobante) {
      comprobanteAdjuntoId = await guardarAdjunto(
        {
          entidad: 'caja_movimiento',
          entidad_id: movimientoId,
          nombre: d.comprobante.nombre,
          mime: d.comprobante.mime,
          buffer: comprobanteBuffer,
          usuario_id: usuarioId,
        },
        client
      );
    }

    const centralId = await idCentral(client);
    await client.query(
      `insert into caja_movimientos
         (id, sucursal_id, tipo, categoria, medio, importe, comprobante_adjunto_id, usuario_id)
       values ($1, $2, 'egreso', 'retiro_dueno', $3, $4, $5, $6)`,
      [movimientoId, centralId, d.medio, d.importe, comprobanteAdjuntoId, usuarioId]
    );

    await client.query('COMMIT');
    res.status(201).json({ id: movimientoId });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error registrando retiro:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// POST /api/caja/movimientos/:id/anular — solo para renglones sin una fila
// de origen (retiros: referencia_tipo null). Un cobro, un pago o un gasto se
// anulan desde su propia ruta (arrastran su renglón de caja con ellos) para
// no desincronizar los dos lados.
router.post('/movimientos/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  try {
    const movRes = await pool.query(
      'select id, anulado, referencia_tipo from caja_movimientos where id = $1',
      [id]
    );
    const mov = movRes.rows[0];
    if (!mov) {
      return res.status(404).json({ error: 'Movimiento no encontrado' });
    }
    if (mov.anulado) {
      return res.status(400).json({ error: 'Este movimiento ya está anulado' });
    }
    if (mov.referencia_tipo) {
      return res.status(400).json({
        error: `Este movimiento viene de ${mov.referencia_tipo.replace(/_/g, ' ')}: anulalo desde ahí`,
      });
    }
    await pool.query(
      `update caja_movimientos
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [req.usuario!.id, parsed.data.motivo, id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Error anulando movimiento de caja:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
