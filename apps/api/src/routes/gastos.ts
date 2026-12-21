import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';
import { guardar as guardarAdjunto } from '../storage';
import { registrarCajaMovimiento } from '../caja';

const router = Router();

// R5: carga mínima de gastos del Dueño — "Pantalla Dueño/Admin 'Gastos'".
// S9 abre lectura y carga también a Cajero (docs/negocio.md § Cajero: "gastos
// con comprobante" es suyo en Caja Central) y hace que cada gasto deje
// también su renglón en `caja_movimientos`. Anular sigue siendo solo
// Dueño/Admin — misma autoridad que anular una compra o un pedido.
const ROLES_GASTOS = ['dueno', 'admin', 'cajero'] as const;
const ROLES_ANULAR = ['dueno', 'admin'] as const;

const MAX_COMPROBANTE_BYTES = 3 * 1024 * 1024;

const cargarSchema = z.object({
  fecha: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')
    .nullable()
    .optional(),
  tipo: z.enum(['general', 'variable'], {
    errorMap: () => ({ message: 'El tipo tiene que ser general o variable' }),
  }),
  categoria: z.enum(
    ['alquiler', 'sueldos', 'servicios', 'combustible', 'flete', 'mantenimiento', 'otro'],
    { errorMap: () => ({ message: 'Categoría inválida' }) }
  ),
  importe: z.number().positive('El importe tiene que ser mayor a cero'),
  descripcion: z.string().trim().max(500).nullable().optional(),
  // Null = gasto general del negocio, no de una sucursal puntual.
  sucursal_id: z.number().int().positive().nullable().optional(),
  // Foto del comprobante, opcional — mismo mecanismo que la foto del ticket
  // de compra (S2): base64 dentro del JSON, comprimida en el celular/navegador
  // antes de mandarla (ver utilidades/imagen.ts, comprimirFoto).
  comprobante: z
    .object({
      nombre: z.string().trim().min(1, 'Falta el nombre del comprobante'),
      mime: z.string().trim().min(1, 'Falta el tipo del comprobante'),
      datos_base64: z.string().min(1, 'El comprobante está vacío'),
    })
    .nullable()
    .optional(),
});

const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'Contá el motivo de la anulación'),
});

// El comprobante vive en la tabla genérica `adjuntos` (entidad = 'gasto',
// entidad_id = gastos.id), mismo criterio que la foto del ticket de una
// compra — no hace falta una columna FK propia en `gastos`.
async function conDatos(id: number) {
  const { rows } = await pool.query(
    `select g.*,
            s.nombre as sucursal_nombre,
            u.nombre as cargado_por_nombre,
            au.nombre as anulado_por_nombre,
            (select a.id from adjuntos a
              where a.entidad = 'gasto' and a.entidad_id = g.id
              order by a.id limit 1) as comprobante_id
       from gastos g
       left join sucursales s on s.id = g.sucursal_id
       join usuarios u on u.id = g.cargado_por
       left join usuarios au on au.id = g.anulado_por
       where g.id = $1`,
    [id]
  );
  return rows[0];
}

// GET /api/gastos?desde=&hasta=&tipo=&categoria=&sucursal_id= — Dueño/Admin.
// Todos los filtros son opcionales; sin `desde`/`hasta` trae todo. Incluye
// los anulados (el front los tacha y los saca de los totales) porque nada se
// borra acá.
router.get('/', requiereRol(...ROLES_GASTOS), async (req, res) => {
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  const desde = req.query.desde;
  if (typeof desde === 'string' && desde.trim()) {
    valores.push(desde);
    condiciones.push(`g.fecha >= $${valores.length}`);
  }
  const hasta = req.query.hasta;
  if (typeof hasta === 'string' && hasta.trim()) {
    valores.push(hasta);
    condiciones.push(`g.fecha <= $${valores.length}`);
  }
  const tipo = req.query.tipo;
  if (typeof tipo === 'string' && tipo.trim()) {
    valores.push(tipo);
    condiciones.push(`g.tipo = $${valores.length}`);
  }
  const categoria = req.query.categoria;
  if (typeof categoria === 'string' && categoria.trim()) {
    valores.push(categoria);
    condiciones.push(`g.categoria = $${valores.length}`);
  }
  const sq = req.query.sucursal_id;
  if (typeof sq === 'string' && sq.trim()) {
    const sucursalId = Number(sq);
    if (!Number.isInteger(sucursalId)) {
      return res.status(400).json({ error: 'sucursal_id inválido' });
    }
    valores.push(sucursalId);
    condiciones.push(`g.sucursal_id = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query(
      `select g.*,
              s.nombre as sucursal_nombre,
              u.nombre as cargado_por_nombre,
              au.nombre as anulado_por_nombre,
              (select a.id from adjuntos a
                where a.entidad = 'gasto' and a.entidad_id = g.id
                order by a.id limit 1) as comprobante_id
         from gastos g
         left join sucursales s on s.id = g.sucursal_id
         join usuarios u on u.id = g.cargado_por
         left join usuarios au on au.id = g.anulado_por
         ${where}
         order by g.fecha desc, g.id desc`,
      valores
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando gastos:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/gastos — carga rápida (Dueño/Admin). `fecha` por defecto hoy.
router.post('/', requiereRol(...ROLES_GASTOS), async (req, res) => {
  const parsed = cargarSchema.safeParse(req.body);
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
    if (comprobanteBuffer.length === 0) {
      return res.status(400).json({ error: 'El comprobante está vacío' });
    }
    if (comprobanteBuffer.length > MAX_COMPROBANTE_BYTES) {
      return res.status(400).json({ error: 'El comprobante no puede pesar más de 3 MB' });
    }
  }

  try {
    if (d.sucursal_id != null) {
      const sucursalRes = await pool.query('select id from sucursales where id = $1', [
        d.sucursal_id,
      ]);
      if (!sucursalRes.rows[0]) {
        return res.status(400).json({ error: 'La sucursal no existe' });
      }
    }

    const client = await pool.connect();
    let gastoId: number;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: number }>(
        `insert into gastos (fecha, tipo, categoria, importe, descripcion, sucursal_id, cargado_por)
         values (coalesce($1::date, current_date), $2, $3, $4, $5, $6, $7)
         returning id`,
        [
          d.fecha ?? null,
          d.tipo,
          d.categoria,
          d.importe,
          d.descripcion ?? null,
          d.sucursal_id ?? null,
          usuarioId,
        ]
      );
      gastoId = rows[0].id;

      let comprobanteAdjuntoId: number | null = null;
      if (comprobanteBuffer && d.comprobante) {
        comprobanteAdjuntoId = await guardarAdjunto(
          {
            entidad: 'gasto',
            entidad_id: gastoId,
            nombre: d.comprobante.nombre,
            mime: d.comprobante.mime,
            buffer: comprobanteBuffer,
            usuario_id: usuarioId,
          },
          client
        );
      }

      // S9: cada gasto deja también su renglón en Caja Central (egreso, misma
      // categoría — la lista de gastos es subconjunto de la de caja_movimientos,
      // ver db/schema.sql). Mismo sucursal_id que el propio gasto (null =
      // general, igual criterio en las dos tablas). Sin medio de pago propio:
      // gastos nunca lo pidió.
      await registrarCajaMovimiento(
        {
          sucursal_id: d.sucursal_id ?? null,
          tipo: 'egreso',
          categoria: d.categoria,
          importe: d.importe,
          referencia_tipo: 'gasto',
          referencia_id: gastoId,
          comprobante_adjunto_id: comprobanteAdjuntoId,
          usuario_id: usuarioId,
        },
        client
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    res.status(201).json(await conDatos(gastoId));
  } catch (err) {
    console.error('Error registrando gasto:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/gastos/:id/anular — Dueño/Admin, con motivo obligatorio. Nunca se
// borra: queda la fila con su estado final (mismo criterio que
// compras/ventas). S9: también anula el renglón de caja_movimientos que
// generó, para que las dos tablas no queden desincronizadas.
router.post('/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }

  try {
    const gastoRes = await pool.query('select id, anulado from gastos where id = $1', [id]);
    const gasto = gastoRes.rows[0];
    if (!gasto) {
      return res.status(404).json({ error: 'Gasto no encontrado' });
    }
    if (gasto.anulado) {
      return res.status(400).json({ error: 'Este gasto ya está anulado' });
    }

    await pool.query(
      `update gastos
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [req.usuario!.id, parsed.data.motivo, id]
    );
    await pool.query(
      `update caja_movimientos
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where referencia_tipo = 'gasto' and referencia_id = $3 and not anulado`,
      [req.usuario!.id, parsed.data.motivo, id]
    );
    res.json(await conDatos(id));
  } catch (err) {
    console.error('Error anulando gasto:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
