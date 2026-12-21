import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';
import { guardar as guardarAdjunto } from '../storage';

const router = Router();

// Admin/Dueño arman el pedido de la institución (con su repartidor asignado
// desde el vamos, mismo criterio que transferencias — S5); el Repartidor lo
// entrega: ajusta lo realmente entregado, junta firma o foto del remito. Sin
// eso, el pedido no pasa a `entregado` (docs/negocio.md § Repartidor). La
// devolución (lo pedido y no entregado) la resuelve Admin después, cuando
// decide si vuelve a stock o se anota como merma.
const ROLES_ARMAR = ['dueno', 'admin'] as const;
// C1: Cajero lee todos (solo lectura, "Registros del día" de /caja, pestaña
// "Pedidos mayoristas entregados").
const ROLES_LECTURA = ['repartidor', 'dueno', 'admin', 'cajero'] as const;
const ROLES_REPARTO = ['repartidor', 'dueno', 'admin'] as const;
const ROLES_ADMIN = ['dueno', 'admin'] as const;

const MAX_FOTO_BYTES = 3 * 1024 * 1024;

const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad_pedida: z.number().positive('La cantidad tiene que ser mayor a cero'),
  // Opcional: si no viene, se toma productos.precio_mayorista al momento de
  // armar el pedido.
  precio_unitario: z.number().nonnegative('El precio no puede ser negativo').optional(),
});

const crearSchema = z.object({
  cliente_id: z.number().int().positive('Falta el cliente'),
  repartidor_id: z.number().int().positive('Falta el repartidor'),
  fecha_entrega: z.string().trim().min(1).nullable().optional(),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

const fotoSchema = z.object({
  nombre: z.string().trim().min(1),
  mime: z.string().trim().min(1),
  datos_base64: z.string().min(1),
});

const entregarRenglonSchema = z.object({
  id: z.number().int().positive(),
  cantidad_entregada: z.number().nonnegative('La cantidad entregada no puede ser negativa'),
});

const entregarSchema = z
  .object({
    renglones: z.array(entregarRenglonSchema).min(1, 'Agregá al menos un renglón'),
    recibido_por_nombre: z.string().trim().min(1, 'Falta quién recibe'),
    firma: fotoSchema.nullable().optional(),
    foto: fotoSchema.nullable().optional(),
  })
  .refine((d) => d.firma != null || d.foto != null, {
    message: 'Sin firma o foto del remito, la entrega no se puede confirmar',
  });

const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

const devolucionRenglonSchema = z
  .object({
    id: z.number().int().positive(),
    destino: z.enum(['stock', 'merma']),
    motivo: z.enum(['se_paso', 'vino_mal', 'se_rompio']).optional(),
  })
  .refine((r) => r.destino !== 'merma' || r.motivo != null, {
    message: 'Si la devolución va a merma, hace falta el motivo',
  });
const devolucionSchema = z.object({
  renglones: z.array(devolucionRenglonSchema).min(1, 'Agregá al menos un renglón'),
});

interface PedidoFila {
  id: number;
  numero: string;
  cliente_id: number;
  fecha_pedido: string;
  fecha_entrega: string | null;
  repartidor_id: number;
  estado: string;
  total: string | null;
  creado_por: number;
  creado_en: string;
  anulado: boolean;
  anulado_por: number | null;
  anulado_en: string | null;
  motivo_anulacion: string | null;
}

async function idDeposito(client: PoolClient | typeof pool = pool): Promise<number | null> {
  const { rows } = await client.query<{ id: number }>(
    'select id from sucursales where es_central = true limit 1'
  );
  return rows[0]?.id ?? null;
}

// Correlativo por año con candado, mismo patrón que listas_compra /
// pedidos_sucursal / ventas.
async function generarNumero(client: PoolClient, tabla: string, prefijo: string, fecha: string): Promise<string> {
  const anio = fecha.slice(0, 4);
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`${tabla}_${anio}`]);
  const { rows } = await client.query<{ numero: string }>(
    `select numero from ${tabla} where numero like $1 order by numero desc limit 1`,
    [`${prefijo}-${anio}-%`]
  );
  const ultimo = rows[0]?.numero;
  const siguiente = ultimo ? Number(ultimo.slice(-4)) + 1 : 1;
  return `${prefijo}-${anio}-${String(siguiente).padStart(4, '0')}`;
}

async function construirDetalle(pedido: PedidoFila) {
  const [renglones, cabecera, remito] = await Promise.all([
    pool.query(
      `select r.id, r.producto_id, p.nombre as producto_nombre, p.unidad_venta,
              r.cantidad_pedida, r.cantidad_entregada, r.precio_unitario,
              r.devolucion_resuelta, r.devolucion_destino
       from pedidos_mayoristas_renglones r
       join productos p on p.id = r.producto_id
       where r.pedido_id = $1
       order by r.id`,
      [pedido.id]
    ),
    pool.query(
      `select c.nombre as cliente_nombre, c.telefono as cliente_telefono,
              u1.nombre as repartidor_nombre, u2.nombre as creado_por_nombre
       from clientes c
       join usuarios u1 on u1.id = $2
       join usuarios u2 on u2.id = $3
       where c.id = $1`,
      [pedido.cliente_id, pedido.repartidor_id, pedido.creado_por]
    ),
    pool.query(
      `select id, numero, firma_adjunto_id, foto_adjunto_id, recibido_por_nombre, fecha_hora
       from remitos where pedido_id = $1`,
      [pedido.id]
    ),
  ]);
  return {
    ...pedido,
    cliente_nombre: cabecera.rows[0]?.cliente_nombre ?? null,
    cliente_telefono: cabecera.rows[0]?.cliente_telefono ?? null,
    repartidor_nombre: cabecera.rows[0]?.repartidor_nombre ?? null,
    creado_por_nombre: cabecera.rows[0]?.creado_por_nombre ?? null,
    renglones: renglones.rows,
    remito: remito.rows[0] ?? null,
  };
}

// POST /api/pedidos-mayoristas — Admin/Dueño arma el pedido de una
// institución (cliente tipo mayorista) con su repartidor ya asignado.
router.post('/', requiereRol(...ROLES_ARMAR), async (req, res) => {
  const parsed = crearSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const clienteRes = await pool.query<{ id: number; tipo: string; activo: boolean }>(
      'select id, tipo, activo from clientes where id = $1',
      [d.cliente_id]
    );
    const cliente = clienteRes.rows[0];
    if (!cliente || cliente.tipo !== 'mayorista') {
      return res.status(400).json({ error: 'El cliente no existe o no es mayorista' });
    }
    if (!cliente.activo) {
      return res.status(400).json({ error: 'El cliente está desactivado' });
    }

    const repartidorRes = await pool.query(
      `select id from usuarios where id = $1 and rol = 'repartidor' and activo`,
      [d.repartidor_id]
    );
    if (!repartidorRes.rows[0]) {
      return res.status(400).json({ error: 'El repartidor no existe o no está activo' });
    }

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await pool.query<{ id: number; precio_mayorista: string; activo: boolean }>(
      'select id, precio_mayorista, activo from productos where id = any($1::int[])',
      [productoIds]
    );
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
      const fechaHoy = new Date().toISOString().slice(0, 10);
      const numero = await generarNumero(client, 'pedidos_mayoristas', 'PMY', fechaHoy);

      const pedidoRes = await client.query<PedidoFila>(
        `insert into pedidos_mayoristas (numero, cliente_id, repartidor_id, fecha_entrega, creado_por)
         values ($1, $2, $3, $4, $5)
         returning *`,
        [numero, d.cliente_id, d.repartidor_id, d.fecha_entrega ?? null, usuarioId]
      );
      const pedido = pedidoRes.rows[0];

      for (const r of d.renglones) {
        const producto = mapaProductos.get(r.producto_id)!;
        const precio = r.precio_unitario ?? Number(producto.precio_mayorista);
        await client.query(
          `insert into pedidos_mayoristas_renglones (pedido_id, producto_id, cantidad_pedida, precio_unitario)
           values ($1, $2, $3, $4)`,
          [pedido.id, r.producto_id, r.cantidad_pedida, precio]
        );
      }

      await client.query('COMMIT');
      res.status(201).json(await construirDetalle(pedido));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Error creando pedido mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/pedidos-mayoristas?estado=&cliente_id= — Repartidor: solo los
// suyos (ignora los filtros). Dueño/admin: todos, con estado/cliente_id
// opcionales de verdad.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const usuario = req.usuario!;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (usuario.rol === 'repartidor') {
    valores.push(usuario.id);
    condiciones.push(`p.repartidor_id = $${valores.length}`);
  } else {
    const cq = req.query.cliente_id;
    if (typeof cq === 'string' && cq.trim()) {
      const clienteId = Number(cq);
      if (!Number.isInteger(clienteId)) {
        return res.status(400).json({ error: 'cliente_id inválido' });
      }
      valores.push(clienteId);
      condiciones.push(`p.cliente_id = $${valores.length}`);
    }
    // C1: fecha opcional, sobre la entrega (Registros del día de /caja).
    const fq = req.query.fecha;
    if (typeof fq === 'string' && fq.trim()) {
      valores.push(fq);
      condiciones.push(`p.fecha_entrega = $${valores.length}`);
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
      `select p.* from pedidos_mayoristas p ${where} order by p.creado_en desc, p.id desc`,
      valores
    );
    res.json(await Promise.all(rows.map((p) => construirDetalle(p))));
  } catch (err) {
    console.error('Error listando pedidos mayoristas:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/pedidos-mayoristas/:id — Dueño/admin cualquiera; Repartidor solo
// el suyo.
router.get('/:id', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_mayoristas where id = $1', [id]);
    const pedido = rows[0];
    if (!pedido) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (req.usuario!.rol === 'repartidor' && pedido.repartidor_id !== req.usuario!.id) {
      return res.status(403).json({ error: 'Ese pedido no es tuyo' });
    }
    res.json(await construirDetalle(pedido));
  } catch (err) {
    console.error('Error leyendo el pedido mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/pedidos-mayoristas/:id/salir — Repartidor (el suyo) o Dueño/Admin.
// Solo cambia el estado, no mueve stock: es la marca de "ya lo tengo en el
// camión, va en mi hoja de ruta de hoy".
router.put('/:id/salir', requiereRol(...ROLES_REPARTO), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const usuario = req.usuario!;
  try {
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_mayoristas where id = $1', [id]);
    const pedido = rows[0];
    if (!pedido) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.anulado) {
      return res.status(400).json({ error: 'El pedido está anulado' });
    }
    if (usuario.rol === 'repartidor' && pedido.repartidor_id !== usuario.id) {
      return res.status(403).json({ error: 'Ese pedido no es tuyo' });
    }
    if (pedido.estado !== 'pedido') {
      return res.json(await construirDetalle(pedido));
    }
    const actualizada = await pool.query<PedidoFila>(
      `update pedidos_mayoristas set estado = 'en_ruta' where id = $1 returning *`,
      [id]
    );
    res.json(await construirDetalle(actualizada.rows[0]));
  } catch (err) {
    console.error('Error marcando salida del pedido mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/pedidos-mayoristas/:id/entregar — Repartidor (el suyo) o
// Dueño/Admin. Ajusta lo realmente entregado renglón por renglón (hay que
// mandarlos todos, mismo criterio que recibir una transferencia o validar una
// compra), junta quién recibe y firma o foto del remito. Sin firma ni foto no
// hay entrega (docs/negocio.md § Repartidor): el schema ya lo exige. Genera
// un movimiento_stock `venta_mayorista` por renglón entregado (sale del
// depósito) y arma el remito.
router.put('/:id/entregar', requiereRol(...ROLES_REPARTO), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = entregarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;

  for (const imagen of [d.firma, d.foto]) {
    if (imagen && !imagen.mime.startsWith('image/')) {
      return res.status(400).json({ error: 'La firma y la foto tienen que ser imágenes' });
    }
  }
  let firmaBuffer: Buffer | null = null;
  let fotoBuffer: Buffer | null = null;
  try {
    if (d.firma) firmaBuffer = Buffer.from(d.firma.datos_base64, 'base64');
    if (d.foto) fotoBuffer = Buffer.from(d.foto.datos_base64, 'base64');
  } catch {
    return res.status(400).json({ error: 'La firma o la foto no son válidas' });
  }
  if ((firmaBuffer && firmaBuffer.length > MAX_FOTO_BYTES) || (fotoBuffer && fotoBuffer.length > MAX_FOTO_BYTES)) {
    return res.status(400).json({ error: 'La imagen no puede pesar más de 3 MB' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pedidoRes = await client.query<PedidoFila>('select * from pedidos_mayoristas where id = $1 for update', [
      id,
    ]);
    const pedido = pedidoRes.rows[0];
    if (!pedido) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'El pedido está anulado' });
    }
    if (usuario.rol === 'repartidor' && pedido.repartidor_id !== usuario.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ese pedido no es tuyo' });
    }
    if (pedido.estado === 'entregado' || pedido.estado === 'facturado') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Este pedido ya fue entregado' });
    }

    const renglonesRes = await client.query<{
      id: number;
      producto_id: number;
      cantidad_pedida: string;
      precio_unitario: string;
    }>(
      'select id, producto_id, cantidad_pedida, precio_unitario from pedidos_mayoristas_renglones where pedido_id = $1',
      [id]
    );
    const idsActuales = new Set(renglonesRes.rows.map((r) => r.id));
    const idsBody = new Set(d.renglones.map((r) => r.id));
    const faltaAlguno =
      idsActuales.size !== idsBody.size || [...idsActuales].some((rid) => !idsBody.has(rid));
    if (faltaAlguno) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Mandá todos los renglones del pedido para entregar' });
    }

    const depositoId = await idDeposito(client);
    if (!depositoId) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'No hay una sucursal marcada como Central' });
    }

    let total = 0;
    for (const rBody of d.renglones) {
      const actual = renglonesRes.rows.find((r) => r.id === rBody.id)!;
      const precio = Number(actual.precio_unitario);
      total += rBody.cantidad_entregada * precio;

      await client.query('update pedidos_mayoristas_renglones set cantidad_entregada = $1 where id = $2', [
        rBody.cantidad_entregada,
        rBody.id,
      ]);

      if (rBody.cantidad_entregada > 0) {
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('venta_mayorista', $1, $2, $3, $4, $5, 'pedido_mayorista', $6)`,
          [depositoId, actual.producto_id, -rBody.cantidad_entregada, precio, usuario.id, id]
        );
      }
    }

    const fechaHoy = new Date().toISOString().slice(0, 10);
    const numeroRemito = await generarNumero(client, 'remitos', 'REM', fechaHoy);

    // El check "firma o foto" de `remitos` se evalúa en cada INSERT (Postgres
    // no permite diferir un CHECK, solo UNIQUE/FK): no se puede insertar la
    // fila primero con las dos en null y completarla después. Se reserva el
    // id de la secuencia, se suben los adjuntos con ese id ya conocido y
    // recién con las dos columnas resueltas se inserta `remitos` una sola vez.
    const idRes = await client.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('remitos', 'id')) as nextval`
    );
    const remitoId = Number(idRes.rows[0].nextval);

    let firmaAdjuntoId: number | null = null;
    let fotoAdjuntoId: number | null = null;
    if (firmaBuffer) {
      firmaAdjuntoId = await guardarAdjunto(
        { entidad: 'remito', entidad_id: remitoId, nombre: d.firma!.nombre, mime: d.firma!.mime, buffer: firmaBuffer, usuario_id: usuario.id },
        client
      );
    }
    if (fotoBuffer) {
      fotoAdjuntoId = await guardarAdjunto(
        { entidad: 'remito', entidad_id: remitoId, nombre: d.foto!.nombre, mime: d.foto!.mime, buffer: fotoBuffer, usuario_id: usuario.id },
        client
      );
    }

    await client.query(
      `insert into remitos (id, pedido_id, numero, firma_adjunto_id, foto_adjunto_id, recibido_por_nombre, creado_por)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [remitoId, id, numeroRemito, firmaAdjuntoId, fotoAdjuntoId, d.recibido_por_nombre, usuario.id]
    );

    const actualizado = await client.query<PedidoFila>(
      `update pedidos_mayoristas
       set estado = 'entregado', fecha_entrega = current_date, total = $1
       where id = $2
       returning *`,
      [total, id]
    );

    // S9: la entrega deja la deuda de la institución cargada en
    // cuentas_corrientes_clientes — "cuenta corriente a 30/60/90 días"
    // (docs/negocio.md § Área 5). Vencimiento = hoy (fecha_entrega) + el
    // plazo de esa institución (clientes_mayoristas_datos.plazo_dias, 30 si
    // todavía no tiene esa fila cargada — mismo default que la columna).
    if (total > 0) {
      const plazoRes = await client.query<{ plazo_dias: number }>(
        'select plazo_dias from clientes_mayoristas_datos where cliente_id = $1',
        [pedido.cliente_id]
      );
      const plazoDias = plazoRes.rows[0]?.plazo_dias ?? 30;
      await client.query(
        `insert into cuentas_corrientes_clientes
           (cliente_id, tipo, importe, referencia_tipo, referencia_id, fecha, vencimiento, creado_por)
         values ($1, 'deuda', $2, 'pedido_mayorista', $3, current_date, current_date + $4::int, $5)`,
        [pedido.cliente_id, total, id, plazoDias, usuario.id]
      );
    }

    await client.query('COMMIT');
    res.json(await construirDetalle(actualizado.rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error entregando pedido mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// PUT /api/pedidos-mayoristas/:id/devolucion — Dueño/Admin deciden, renglón
// por renglón, si lo pedido y no entregado (cantidad_pedida −
// cantidad_entregada) vuelve a stock del depósito o se registra como merma
// (docs/negocio.md § Repartidor: "lo rechazado vuelve a Central como
// devolución — stock o merma, decide Admin"). Solo aplica a pedidos ya
// entregados, con renglones que todavía no se resolvieron.
router.put('/:id/devolucion', requiereRol(...ROLES_ADMIN), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = devolucionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pedidoRes = await client.query<PedidoFila>('select * from pedidos_mayoristas where id = $1 for update', [
      id,
    ]);
    const pedido = pedidoRes.rows[0];
    if (!pedido) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.estado !== 'entregado' && pedido.estado !== 'facturado') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'El pedido todavía no fue entregado' });
    }

    const depositoId = await idDeposito(client);
    if (!depositoId) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'No hay una sucursal marcada como Central' });
    }

    for (const rBody of d.renglones) {
      const renglonRes = await client.query<{
        id: number;
        producto_id: number;
        cantidad_pedida: string;
        cantidad_entregada: string | null;
        devolucion_resuelta: boolean;
      }>(
        `select id, producto_id, cantidad_pedida, cantidad_entregada, devolucion_resuelta
         from pedidos_mayoristas_renglones where id = $1 and pedido_id = $2`,
        [rBody.id, id]
      );
      const renglon = renglonRes.rows[0];
      if (!renglon) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Hay un renglón que no pertenece a este pedido' });
      }
      if (renglon.devolucion_resuelta) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Ese renglón ya tiene la devolución resuelta' });
      }
      const diferencia = Number(renglon.cantidad_pedida) - Number(renglon.cantidad_entregada ?? 0);
      if (!(diferencia > 0)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Ese renglón no tiene devolución (se entregó todo)' });
      }

      if (rBody.destino === 'stock') {
        const productoRes = await client.query<{ precio_costo: string }>(
          'select precio_costo from productos where id = $1',
          [renglon.producto_id]
        );
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('devolucion', $1, $2, $3, $4, $5, 'pedido_mayorista', $6)`,
          [depositoId, renglon.producto_id, diferencia, productoRes.rows[0]?.precio_costo ?? null, usuario.id, id]
        );
        await client.query(
          `update pedidos_mayoristas_renglones
           set devolucion_resuelta = true, devolucion_destino = 'stock'
           where id = $1`,
          [renglon.id]
        );
      } else {
        const productoRes = await client.query<{ precio_costo: string; factor_conversion: string }>(
          'select precio_costo, factor_conversion from productos where id = $1',
          [renglon.producto_id]
        );
        const producto = productoRes.rows[0];
        const precioUnitario = producto ? Number(producto.precio_costo) / Number(producto.factor_conversion) : null;

        const mermaRes = await client.query<{ id: number }>(
          `insert into merma (sucursal_id, producto_id, cantidad, motivo, cargado_por, estado, confirmado_por, confirmado_en)
           values ($1, $2, $3, $4, $5, 'confirmada', $5, now())
           returning id`,
          [depositoId, renglon.producto_id, diferencia, rBody.motivo, usuario.id]
        );
        const movRes = await client.query<{ id: number }>(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('merma', $1, $2, $3, $4, $5, 'merma', $6)
           returning id`,
          [depositoId, renglon.producto_id, -diferencia, precioUnitario, usuario.id, mermaRes.rows[0].id]
        );
        await client.query('update merma set movimiento_id = $1 where id = $2', [
          movRes.rows[0].id,
          mermaRes.rows[0].id,
        ]);
        await client.query(
          `update pedidos_mayoristas_renglones
           set devolucion_resuelta = true, devolucion_destino = 'merma', merma_id = $1
           where id = $2`,
          [mermaRes.rows[0].id, renglon.id]
        );
      }
    }

    await client.query('COMMIT');
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_mayoristas where id = $1', [id]);
    res.json(await construirDetalle(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error resolviendo devolución mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// POST /api/pedidos-mayoristas/:id/anular — Dueño/Admin, con motivo
// obligatorio. Nunca borra: si ya estaba entregado, genera el movimiento
// contrario de cada `venta_mayorista` (misma cantidad en positivo); si
// todavía no, solo marca el pedido como anulado. No factura lo anulado (S10).
router.post('/:id/anular', requiereRol(...ROLES_ADMIN), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const motivo = parsed.data.motivo;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pedidoRes = await client.query<PedidoFila>('select * from pedidos_mayoristas where id = $1 for update', [
      id,
    ]);
    const pedido = pedidoRes.rows[0];
    if (!pedido) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    if (pedido.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'El pedido ya está anulado' });
    }

    if (pedido.estado === 'entregado' || pedido.estado === 'facturado') {
      const movimientosRes = await client.query<{
        sucursal_id: number;
        producto_id: number;
        cantidad: string;
        precio_unitario: string | null;
      }>(
        `select sucursal_id, producto_id, cantidad, precio_unitario
         from movimientos_stock
         where referencia_tipo = 'pedido_mayorista' and referencia_id = $1
           and tipo = 'venta_mayorista' and not anulado`,
        [id]
      );
      for (const m of movimientosRes.rows) {
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('venta_mayorista', $1, $2, $3, $4, $5, 'anulacion_pedido_mayorista', $6)`,
          [m.sucursal_id, m.producto_id, -Number(m.cantidad), m.precio_unitario, usuarioId, id]
        );
      }

      // S9: la deuda que dejó la entrega (si la había) se anula con el mismo
      // motivo — mismo criterio que anular la deuda de una compra a
      // proveedor (S3/compras.ts): no se inserta una fila de signo
      // contrario, se marca anulada la que ya existe.
      await client.query(
        `update cuentas_corrientes_clientes
         set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
         where referencia_tipo = 'pedido_mayorista' and referencia_id = $3 and tipo = 'deuda' and not anulado`,
        [usuarioId, motivo, id]
      );
    }

    await client.query(
      `update pedidos_mayoristas
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, motivo, id]
    );

    await client.query('COMMIT');
    registrarAuditoriaGlobal({
      tipo: 'anulacion',
      usuario_id: usuarioId,
      rol: req.usuario!.rol,
      ip: req.ip ?? null,
      entidad: 'pedido',
      entidad_id: id,
      detalle: motivo,
    });
    const { rows } = await pool.query<PedidoFila>('select * from pedidos_mayoristas where id = $1', [id]);
    res.json(await construirDetalle(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error anulando pedido mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
