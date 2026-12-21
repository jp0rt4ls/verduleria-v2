import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Arma la transferencia Admin/Dueño (desde un pedido confirmado de R3, con
// "Preparar", o suelta). El Repartidor confirma carga y, si le toca a él,
// también puede confirmar la recepción (igual que la Encargada, ver
// docs/handoff/S5.md). Dueño/Admin pueden todo, como en el resto del sistema.
const ROLES_CREAR = ['dueno', 'admin'] as const;
// C1: Cajero lee todas (solo lectura, "Registros del día" de /caja).
const ROLES_LECTURA = ['repartidor', 'encargada', 'dueno', 'admin', 'cajero'] as const;
const ROLES_CARGAR = ['repartidor', 'dueno', 'admin'] as const;
const ROLES_RECIBIR = ['repartidor', 'encargada', 'dueno', 'admin'] as const;

const renglonSchema = z
  .object({
    producto_id: z.number().int().positive('Falta el producto en un renglón'),
    cantidad_bultos: z.number().positive().nullable().optional(),
    cantidad_kg: z.number().positive().nullable().optional(),
  })
  .refine((r) => (r.cantidad_bultos != null) !== (r.cantidad_kg != null), {
    message: 'Cargá la cantidad en bultos o en kg, no las dos ni ninguna',
  });

const crearSchema = z.object({
  pedido_id: z.number().int().positive().nullable().optional(),
  destino_id: z.number().int().positive().nullable().optional(),
  repartidor_id: z.number().int().positive('Falta el repartidor'),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

const recibirRenglonSchema = z.object({
  id: z.number().int().positive(),
  cantidad_recibida: z.number().nonnegative('La cantidad recibida no puede ser negativa'),
});
const recibirSchema = z.object({
  renglones: z.array(recibirRenglonSchema).min(1, 'Agregá al menos un renglón'),
});

interface TransferenciaFila {
  id: number;
  pedido_id: number | null;
  origen_id: number;
  destino_id: number;
  repartidor_id: number;
  estado: string;
  creado_por: number;
  creado_en: string;
  fecha_carga: string | null;
  fecha_recepcion: string | null;
  recibida_por: number | null;
}

async function idDeposito(): Promise<number | null> {
  const { rows } = await pool.query<{ id: number }>('select id from sucursales where es_central = true limit 1');
  return rows[0]?.id ?? null;
}

async function construirDetalle(t: TransferenciaFila) {
  const [renglones, cabecera] = await Promise.all([
    pool.query(
      `select r.id, r.producto_id, p.nombre as producto_nombre, p.unidad_venta, p.unidad_compra,
              r.cantidad_bultos, r.cantidad_enviada, r.precio_traspaso,
              r.cantidad_recibida, r.diferencia
       from transferencias_renglones r
       join productos p on p.id = r.producto_id
       where r.transferencia_id = $1
       order by r.id`,
      [t.id]
    ),
    pool.query(
      `select so.nombre as origen_nombre, sd.nombre as destino_nombre,
              ur.nombre as repartidor_nombre, uc.nombre as creado_por_nombre,
              urec.nombre as recibida_por_nombre,
              pe.numero as pedido_numero
       from sucursales so
       join sucursales sd on sd.id = $2
       join usuarios ur on ur.id = $3
       join usuarios uc on uc.id = $4
       left join usuarios urec on urec.id = $5
       left join pedidos_sucursal pe on pe.id = $6
       where so.id = $1`,
      [t.origen_id, t.destino_id, t.repartidor_id, t.creado_por, t.recibida_por, t.pedido_id]
    ),
  ]);
  return {
    ...t,
    origen_nombre: cabecera.rows[0]?.origen_nombre ?? null,
    destino_nombre: cabecera.rows[0]?.destino_nombre ?? null,
    repartidor_nombre: cabecera.rows[0]?.repartidor_nombre ?? null,
    creado_por_nombre: cabecera.rows[0]?.creado_por_nombre ?? null,
    recibida_por_nombre: cabecera.rows[0]?.recibida_por_nombre ?? null,
    pedido_numero: cabecera.rows[0]?.pedido_numero ?? null,
    renglones: renglones.rows,
  };
}

// POST /api/transferencias — Dueño/Admin. Si viene pedido_id, tiene que estar
// `confirmado` y sin una transferencia previa (el índice único de
// db/schema.sql es la garantía real contra la carrera; acá solo evita el 500
// devolviendo un mensaje claro). Si no viene pedido_id, destino_id es
// obligatorio ("también se puede crear una transferencia sin pedido").
router.post('/', requiereRol(...ROLES_CREAR), async (req, res) => {
  const parsed = crearSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const origenId = await idDeposito();
    if (!origenId) {
      return res.status(500).json({ error: 'No hay una sucursal marcada como Central' });
    }

    const repartidorRes = await pool.query(
      `select id from usuarios where id = $1 and rol = 'repartidor' and activo`,
      [d.repartidor_id]
    );
    if (!repartidorRes.rows[0]) {
      return res.status(400).json({ error: 'El repartidor no existe o no está activo' });
    }

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await pool.query<{
      id: number;
      factor_conversion: string;
      precio_traspaso: string;
      activo: boolean;
    }>('select id, factor_conversion, precio_traspaso, activo from productos where id = any($1::int[])', [
      productoIds,
    ]);
    if (productosRes.rows.length !== productoIds.length) {
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }
    if (productosRes.rows.some((p) => !p.activo)) {
      return res.status(400).json({ error: 'Hay un producto inactivo en algún renglón' });
    }
    const mapaProductos = new Map(productosRes.rows.map((p) => [p.id, p]));

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let destinoId: number;
      if (d.pedido_id != null) {
        const pedidoRes = await client.query<{ id: number; estado: string; sucursal_id: number }>(
          'select id, estado, sucursal_id from pedidos_sucursal where id = $1 for update',
          [d.pedido_id]
        );
        const pedido = pedidoRes.rows[0];
        if (!pedido) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'El pedido no existe' });
        }
        if (pedido.estado !== 'confirmado') {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'El pedido tiene que estar confirmado para prepararlo' });
        }
        destinoId = pedido.sucursal_id;
      } else {
        if (!d.destino_id) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Falta la sucursal de destino' });
        }
        destinoId = d.destino_id;
      }

      if (destinoId === origenId) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'El destino no puede ser el depósito' });
      }
      const destinoRes = await client.query('select id from sucursales where id = $1', [destinoId]);
      if (!destinoRes.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'La sucursal de destino no existe' });
      }

      const transferenciaRes = await client.query<TransferenciaFila>(
        `insert into transferencias (pedido_id, origen_id, destino_id, repartidor_id, creado_por)
         values ($1, $2, $3, $4, $5)
         returning *`,
        [d.pedido_id ?? null, origenId, destinoId, d.repartidor_id, usuarioId]
      );
      const transferencia = transferenciaRes.rows[0];

      for (const r of d.renglones) {
        const producto = mapaProductos.get(r.producto_id)!;
        const factor = Number(producto.factor_conversion);
        const cantidadEnviada = r.cantidad_kg != null ? r.cantidad_kg : r.cantidad_bultos! * factor;
        await client.query(
          `insert into transferencias_renglones
             (transferencia_id, producto_id, cantidad_bultos, cantidad_enviada, factor_usado, precio_traspaso)
           values ($1, $2, $3, $4, $5, $6)`,
          [
            transferencia.id,
            r.producto_id,
            r.cantidad_bultos ?? null,
            cantidadEnviada,
            factor,
            producto.precio_traspaso,
          ]
        );
      }

      await client.query('COMMIT');
      res.status(201).json(await construirDetalle(transferencia));
    } catch (err: unknown) {
      await client.query('ROLLBACK');
      if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
        return res.status(400).json({ error: 'Ese pedido ya tiene una transferencia preparada' });
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Error creando transferencia:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/transferencias?estado=&sucursal_id= — Repartidor: solo las suyas.
// Encargada: solo las de su sucursal (destino). Dueño/admin: todas, con
// sucursal_id/estado opcionales de verdad.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const usuario = req.usuario!;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (usuario.rol === 'repartidor') {
    valores.push(usuario.id);
    condiciones.push(`t.repartidor_id = $${valores.length}`);
  } else if (usuario.rol === 'encargada') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`t.destino_id = $${valores.length}`);
  } else {
    const sq = req.query.sucursal_id;
    if (typeof sq === 'string' && sq.trim()) {
      const sucursalId = Number(sq);
      if (!Number.isInteger(sucursalId)) {
        return res.status(400).json({ error: 'sucursal_id inválido' });
      }
      valores.push(sucursalId);
      condiciones.push(`t.destino_id = $${valores.length}`);
    }
    // C1: fecha opcional, sobre cuándo se recibió (Registros del día de
    // /caja, pestaña "Transferencias recibidas").
    const fq = req.query.fecha;
    if (typeof fq === 'string' && fq.trim()) {
      valores.push(fq);
      condiciones.push(`t.fecha_recepcion::date = $${valores.length}`);
    }
  }

  const estado = req.query.estado;
  if (typeof estado === 'string' && estado.trim()) {
    valores.push(estado);
    condiciones.push(`t.estado = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query<TransferenciaFila>(
      `select t.* from transferencias t ${where} order by t.creado_en desc, t.id desc`,
      valores
    );
    res.json(await Promise.all(rows.map((t) => construirDetalle(t))));
  } catch (err) {
    console.error('Error listando transferencias:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/transferencias/:id — Dueño/admin cualquiera; Repartidor/Encargada
// solo la suya.
router.get('/:id', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<TransferenciaFila>('select * from transferencias where id = $1', [id]);
    const t = rows[0];
    if (!t) {
      return res.status(404).json({ error: 'Transferencia no encontrada' });
    }
    const usuario = req.usuario!;
    if (usuario.rol === 'repartidor' && t.repartidor_id !== usuario.id) {
      return res.status(403).json({ error: 'Esa entrega no es tuya' });
    }
    if (usuario.rol === 'encargada' && t.destino_id !== usuario.sucursal_id) {
      return res.status(403).json({ error: 'Esa transferencia no es de tu sucursal' });
    }
    res.json(await construirDetalle(t));
  } catch (err) {
    console.error('Error leyendo la transferencia:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/transferencias/:id/cargar — Repartidor (la suya) o Dueño/Admin.
// Pensado para mandarse offline desde el celular del Repartidor: si ya está
// `en_transito` (reintento de sync tras un corte de señal) devuelve el
// estado actual con 200 en vez de duplicar el movimiento de salida.
router.put('/:id/cargar', requiereRol(...ROLES_CARGAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const usuario = req.usuario!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tRes = await client.query<TransferenciaFila>('select * from transferencias where id = $1 for update', [
      id,
    ]);
    const t = tRes.rows[0];
    if (!t) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transferencia no encontrada' });
    }
    if (usuario.rol === 'repartidor' && t.repartidor_id !== usuario.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Esa entrega no es tuya' });
    }
    if (t.estado === 'en_transito' || t.estado === 'recibida') {
      // Reintento de sync offline: la carga ya se había confirmado, no se
      // vuelve a insertar el movimiento de salida.
      await client.query('ROLLBACK');
      return res.json(await construirDetalle(t));
    }

    const renglonesRes = await client.query<{
      producto_id: number;
      cantidad_enviada: string;
      precio_traspaso: string;
    }>('select producto_id, cantidad_enviada, precio_traspaso from transferencias_renglones where transferencia_id = $1', [
      id,
    ]);

    for (const r of renglonesRes.rows) {
      await client.query(
        `insert into movimientos_stock
           (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
         values ('transferencia_salida', $1, $2, $3, $4, $5, 'transferencia', $6)`,
        [t.origen_id, r.producto_id, -Number(r.cantidad_enviada), r.precio_traspaso, usuario.id, id]
      );
    }

    const actualizada = await client.query<TransferenciaFila>(
      `update transferencias set estado = 'en_transito', fecha_carga = now() where id = $1 returning *`,
      [id]
    );

    if (t.pedido_id != null) {
      await client.query(
        `update pedidos_sucursal set estado = 'en_reparto' where id = $1 and estado = 'confirmado'`,
        [t.pedido_id]
      );
    }

    await client.query('COMMIT');
    res.json(await construirDetalle(actualizada.rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error confirmando carga:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// PUT /api/transferencias/:id/recibir — Encargada de esa sucursal, el
// Repartidor de esa entrega, o Dueño/Admin. Renglón por renglón: hay que
// mandar todos (mismo criterio que validar una compra o confirmar un pedido)
// para que ninguno se pierda en silencio. La diferencia (cantidad_recibida −
// cantidad_enviada) queda en cada renglón, visible para Central.
router.put('/:id/recibir', requiereRol(...ROLES_RECIBIR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = recibirSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tRes = await client.query<TransferenciaFila>('select * from transferencias where id = $1 for update', [
      id,
    ]);
    const t = tRes.rows[0];
    if (!t) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transferencia no encontrada' });
    }
    if (usuario.rol === 'repartidor' && t.repartidor_id !== usuario.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Esa entrega no es tuya' });
    }
    if (usuario.rol === 'encargada' && t.destino_id !== usuario.sucursal_id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Esa transferencia no es de tu sucursal' });
    }
    if (t.estado === 'cargada') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Todavía no se confirmó la carga' });
    }
    if (t.estado === 'recibida') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Esta transferencia ya fue recibida' });
    }

    const renglonesRes = await client.query<{
      id: number;
      producto_id: number;
      cantidad_enviada: string;
      precio_traspaso: string;
    }>('select id, producto_id, cantidad_enviada, precio_traspaso from transferencias_renglones where transferencia_id = $1', [
      id,
    ]);
    const idsActuales = new Set(renglonesRes.rows.map((r) => r.id));
    const idsBody = new Set(d.renglones.map((r) => r.id));
    const faltaAlguno =
      idsActuales.size !== idsBody.size || [...idsActuales].some((rid) => !idsBody.has(rid));
    if (faltaAlguno) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Mandá todos los renglones de la transferencia para recibir' });
    }

    for (const rBody of d.renglones) {
      const actual = renglonesRes.rows.find((r) => r.id === rBody.id)!;
      const diferencia = rBody.cantidad_recibida - Number(actual.cantidad_enviada);

      await client.query(
        'update transferencias_renglones set cantidad_recibida = $1, diferencia = $2 where id = $3',
        [rBody.cantidad_recibida, diferencia, rBody.id]
      );

      // Cantidad recibida 0: no entra nada a la sucursal, no hace falta un
      // movimiento de stock de $0 — la diferencia ya quedó registrada arriba.
      if (rBody.cantidad_recibida > 0) {
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('transferencia_entrada', $1, $2, $3, $4, $5, 'transferencia', $6)`,
          [t.destino_id, actual.producto_id, rBody.cantidad_recibida, actual.precio_traspaso, usuario.id, id]
        );
      }
    }

    const actualizada = await client.query<TransferenciaFila>(
      `update transferencias
       set estado = 'recibida', fecha_recepcion = now(), recibida_por = $1
       where id = $2
       returning *`,
      [usuario.id, id]
    );

    if (t.pedido_id != null) {
      await client.query(
        `update pedidos_sucursal set estado = 'entregado' where id = $1 and estado = 'en_reparto'`,
        [t.pedido_id]
      );
    }

    await client.query('COMMIT');
    res.json(await construirDetalle(actualizada.rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error confirmando recepción:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
