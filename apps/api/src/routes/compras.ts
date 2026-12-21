import { Router } from 'express';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';
import { guardar as guardarAdjunto } from '../storage';

const router = Router();

// Camionero carga sus compras; dueño/admin las leen y validan. Cajero
// (S3) también lee para la sección "Bajó del camión" — ver `paraCajero`
// más abajo, que le oculta precios y total antes de responder.
const ROLES_COMPRAS = ['camionero', 'dueno', 'admin'] as const;
const ROLES_LECTURA = ['camionero', 'dueno', 'admin', 'cajero'] as const;
const ROLES_VALIDAR = ['dueno', 'admin'] as const;
const ROLES_DESCARGA = ['cajero', 'dueno', 'admin'] as const;
const ROLES_ANULAR = ['dueno', 'admin'] as const;

// Vencimiento por defecto de una deuda a proveedor generada al validar una
// compra a cuenta corriente. Constante configurable, como pide el paquete.
const DIAS_VENCIMIENTO_PROVEEDOR = 7;

const MAX_FOTO_BYTES = 3 * 1024 * 1024;

const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad_compra: z.number().positive('La cantidad tiene que ser mayor a cero'),
  precio_unitario: z
    .number()
    .nonnegative('El precio no puede ser negativo')
    .nullable()
    .optional(),
  // R1: si este renglón viene de una lista de compra (checklist tildado),
  // referencia el renglón de listas_compra_renglones que hay que marcar
  // comprado. Los renglones agregados por el camionero ("Compré algo más")
  // no lo mandan.
  lista_renglon_id: z.number().int().positive().nullable().optional(),
  observacion: z.string().trim().max(500).nullable().optional(),
});

const compraSchema = z.object({
  uuid_cliente: z.string().uuid('uuid_cliente inválido'),
  mercado: z.enum(['norte', 'sur', 'central'], {
    errorMap: () => ({ message: 'El mercado tiene que ser norte, sur o central' }),
  }),
  proveedor_id: z.number().int().positive('Falta el proveedor'),
  forma_pago: z.enum(['contado', 'cuenta_corriente'], {
    errorMap: () => ({ message: 'La forma de pago tiene que ser contado o cuenta corriente' }),
  }),
  // R1: de qué lista de compra sale esta compra (checklist del camionero).
  // Null si la compra se cargó libre, como antes de R1.
  lista_id: z.number().int().positive().nullable().optional(),
  observaciones: z.string().trim().max(1000).nullable().optional(),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
  foto: z.object({
    nombre: z.string().trim().min(1, 'Falta el nombre de la foto'),
    mime: z.string().trim().min(1, 'Falta el tipo de la foto'),
    datos_base64: z.string().min(1, 'La foto del ticket es obligatoria'),
  }),
});

const validarRenglonSchema = z.object({
  id: z.number().int().positive(),
  cantidad_compra: z.number().positive('La cantidad tiene que ser mayor a cero'),
  precio_validado: z.number().positive('El precio validado tiene que ser mayor a cero'),
  // R2: el Dueño fija precio de venta y promo mirando el costo recién
  // pagado, desde esta misma pantalla. Opcionales: si un renglón no los
  // manda, el producto no se toca (compatibilidad con quien valida sin
  // tocar precios).
  precio_minorista: z.number().nonnegative('El precio minorista no puede ser negativo').optional(),
  precio_bulto: z.number().nonnegative('El precio de bulto no puede ser negativo').nullable().optional(),
  precio_deposito: z
    .number()
    .nonnegative('El precio de depósito no puede ser negativo')
    .nullable()
    .optional(),
  oferta: z.string().trim().nullable().optional(),
});
const validarSchema = z.object({
  renglones: z.array(validarRenglonSchema).min(1, 'Agregá al menos un renglón'),
  flete_total: z.number().nonnegative('El flete no puede ser negativo').optional(),
});

const descargaRenglonSchema = z.object({
  id: z.number().int().positive(),
  cantidad_descargada: z.number().nonnegative('La cantidad descargada no puede ser negativa'),
});
const descargaSchema = z.object({
  renglones: z.array(descargaRenglonSchema).min(1, 'Agregá al menos un renglón'),
});

const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

interface CompraFila {
  id: number;
  fecha: string;
  mercado: string;
  proveedor_id: number;
  forma_pago: string;
  camionero_id: number;
  estado: string;
  total: string | null;
  flete_total: string | null;
  uuid_cliente: string;
  creado_en: string;
  validada_por: number | null;
  validada_en: string | null;
  descarga_confirmada_por: number | null;
  descarga_confirmada_en: string | null;
  anulado: boolean;
  anulado_por: number | null;
  anulado_en: string | null;
  motivo_anulacion: string | null;
  lista_id: number | null;
  observaciones: string | null;
}

async function construirRespuesta(compra: CompraFila) {
  const [renglones, adjuntos, cabecera] = await Promise.all([
    pool.query(
      // R2: factor_conversion y los precios de venta/promo vigentes del
      // producto viajan acá para que la pantalla de validación calcule el
      // costo por kg y el margen sin pedir el maestro de productos aparte,
      // y para prellenar los campos editables con lo que el producto ya
      // tiene cargado.
      `select r.id, r.producto_id, p.nombre as producto_nombre, p.unidad_compra, p.unidad_venta,
              p.factor_conversion, p.precio_minorista, p.precio_bulto, p.precio_deposito, p.oferta,
              r.cantidad_compra, r.precio_unitario, r.precio_validado, r.factor_usado,
              r.cantidad_descargada
       from compras_renglones r
       join productos p on p.id = r.producto_id
       where r.compra_id = $1
       order by r.id`,
      [compra.id]
    ),
    pool.query(
      `select id, nombre, mime from adjuntos where entidad = 'compra' and entidad_id = $1 order by id`,
      [compra.id]
    ),
    pool.query(
      `select pr.nombre as proveedor_nombre, u.nombre as camionero_nombre, lc.numero_orden as lista_numero_orden
       from proveedores pr
       join usuarios u on u.id = $2
       left join listas_compra lc on lc.id = $3
       where pr.id = $1`,
      [compra.proveedor_id, compra.camionero_id, compra.lista_id]
    ),
  ]);
  return {
    ...compra,
    proveedor_nombre: cabecera.rows[0]?.proveedor_nombre ?? null,
    camionero_nombre: cabecera.rows[0]?.camionero_nombre ?? null,
    lista_numero_orden: cabecera.rows[0]?.lista_numero_orden ?? null,
    renglones: renglones.rows,
    adjuntos: adjuntos.rows,
  };
}

// El cajero (S3, "Bajó del camión") lee compras para confirmar la descarga
// del camión, pero la regla de negocio es clara: "no ve costos de compra,
// márgenes ni cajas de sucursales" (docs/negocio.md § Cajero General). Le
// sacamos precios y total antes de responder; cantidades y estados quedan.
function paraCajero(compra: Awaited<ReturnType<typeof construirRespuesta>>) {
  return {
    ...compra,
    total: null,
    flete_total: null,
    renglones: compra.renglones.map((r: Record<string, unknown>) => {
      const { precio_unitario: _pu, precio_validado: _pv, ...resto } = r;
      return resto;
    }),
  };
}

async function buscarPorUuid(uuid: string): Promise<CompraFila | null> {
  const { rows } = await pool.query('select * from compras where uuid_cliente = $1', [uuid]);
  return rows[0] ?? null;
}

// GET /api/compras?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&estado=
// Camionero: solo las suyas. Dueño/admin: todas. Cajero (S3): todas, pero
// sin precios ni total (ver `paraCajero`) — las necesita para "Bajó del
// camión", no para ver costos.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const { desde, hasta, estado } = req.query;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (req.usuario!.rol === 'camionero') {
    valores.push(req.usuario!.id);
    condiciones.push(`c.camionero_id = $${valores.length}`);
  }
  if (typeof desde === 'string' && desde) {
    valores.push(desde);
    condiciones.push(`c.fecha >= $${valores.length}`);
  }
  if (typeof hasta === 'string' && hasta) {
    valores.push(hasta);
    condiciones.push(`c.fecha <= $${valores.length}`);
  }
  if (typeof estado === 'string' && estado) {
    valores.push(estado);
    condiciones.push(`c.estado = $${valores.length}`);
  }
  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query<CompraFila>(
      `select c.* from compras c ${where} order by c.fecha desc, c.id desc`,
      valores
    );
    let completas = await Promise.all(rows.map((fila) => construirRespuesta(fila)));
    if (req.usuario!.rol === 'cajero') {
      completas = completas.map(paraCajero);
    }
    res.json(completas);
  } catch (err) {
    console.error('Error listando compras:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/compras/por-validar — compras `enviada` (sin validar ni anular),
// con renglones, proveedor, camionero y adjuntos, para la pantalla de
// Admin/Dueño "Compras por validar".
router.get('/por-validar', requiereRol('dueno', 'admin'), async (_req, res) => {
  try {
    const { rows } = await pool.query<CompraFila>(
      `select c.* from compras c where c.estado = 'enviada' and not c.anulado
       order by c.fecha, c.id`
    );
    const completas = await Promise.all(rows.map((fila) => construirRespuesta(fila)));
    res.json(completas);
  } catch (err) {
    console.error('Error listando compras por validar:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/compras/listado?desde=&hasta=&mercado= — vista del Dueño
// "Listado de compra" (R2/F3): un renglón por fila de cada compra ya
// validada, con de dónde salió, el costo por kg que quedó en su movimiento
// de ingreso (ya con el flete prorrateado, si lo tuvo) y el precio de venta
// que se fijó AL VALIDAR esa compra (F3 [#3]) — no el vigente hoy, que
// viaja aparte (`precio_vigente_hoy`, solo si es distinto) para que el
// Dueño vea los dos sin confundirlos.
//
// F3 [#3]: "precio al validar" se reconstruye desde `precios_historial` —
// el último cambio de `precio_minorista` a esa fecha/hora o antes (R2 guarda
// el cambio en la misma transacción de `validar`, así que su fecha_hora
// coincide con `compras.validada_en`); si no hubo ninguno todavía a esa
// fecha, el primer cambio POSTERIOR revela cuál era el valor antes de él
// (`valor_anterior`); si el precio nunca cambió, sigue siendo el vigente
// hoy en `productos.precio_minorista`.
router.get('/listado', requiereRol('dueno', 'admin'), async (req, res) => {
  const { desde, hasta, mercado } = req.query;
  const condiciones: string[] = [`c.estado = 'validada'`, `not c.anulado`];
  const valores: unknown[] = [];

  if (typeof desde === 'string' && desde) {
    valores.push(desde);
    condiciones.push(`c.fecha >= $${valores.length}`);
  }
  if (typeof hasta === 'string' && hasta) {
    valores.push(hasta);
    condiciones.push(`c.fecha <= $${valores.length}`);
  }
  if (typeof mercado === 'string' && mercado) {
    valores.push(mercado);
    condiciones.push(`c.mercado = $${valores.length}`);
  }
  const where = `where ${condiciones.join(' and ')}`;

  try {
    const { rows } = await pool.query(
      `select c.id as compra_id, c.fecha, c.mercado, pr.nombre as proveedor_nombre,
              p.id as producto_id, p.nombre as producto_nombre, r.cantidad_compra as cantidad,
              p.unidad_compra, ms.precio_unitario as costo_unitario,
              p.precio_minorista as precio_vigente_hoy, p.oferta,
              coalesce(
                (select ph.valor_nuevo from precios_historial ph
                 where ph.producto_id = p.id and ph.campo = 'precio_minorista' and ph.fecha_hora <= c.validada_en
                 order by ph.fecha_hora desc limit 1),
                (select ph2.valor_anterior from precios_historial ph2
                 where ph2.producto_id = p.id and ph2.campo = 'precio_minorista' and ph2.fecha_hora > c.validada_en
                 order by ph2.fecha_hora asc limit 1),
                p.precio_minorista
              ) as precio_al_validar
       from compras c
       join proveedores pr on pr.id = c.proveedor_id
       join compras_renglones r on r.compra_id = c.id
       join productos p on p.id = r.producto_id
       left join movimientos_stock ms
         on ms.referencia_tipo = 'compra' and ms.referencia_id = c.id
        and ms.producto_id = r.producto_id and ms.tipo = 'ingreso_compra' and not ms.anulado
       ${where}
       order by c.fecha desc, c.id desc, r.id`,
      valores
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando compras (vista Dueño):', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/compras — cabecera + renglones + foto (base64) en un solo JSON,
// pensado para mandarse offline-first desde la cola de IndexedDB del celular.
// Idempotente por uuid_cliente: si ya existe, devuelve la existente con 200
// en vez de duplicarla (reintento de sync tras un corte de señal).
router.post('/', requiereRol(...ROLES_COMPRAS), async (req, res) => {
  const parsed = compraSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  if (!d.foto.mime.startsWith('image/')) {
    return res.status(400).json({ error: 'La foto tiene que ser una imagen' });
  }

  let fotoBuffer: Buffer;
  try {
    fotoBuffer = Buffer.from(d.foto.datos_base64, 'base64');
  } catch {
    return res.status(400).json({ error: 'La foto del ticket no es válida' });
  }
  if (fotoBuffer.length === 0) {
    return res.status(400).json({ error: 'La foto del ticket es obligatoria' });
  }
  if (fotoBuffer.length > MAX_FOTO_BYTES) {
    return res.status(400).json({ error: 'La foto no puede pesar más de 3 MB' });
  }

  try {
    const existente = await buscarPorUuid(d.uuid_cliente);
    if (existente) {
      return res.status(200).json(await construirRespuesta(existente));
    }

    const proveedorRes = await pool.query('select id, mercado from proveedores where id = $1', [
      d.proveedor_id,
    ]);
    const proveedor = proveedorRes.rows[0];
    if (!proveedor) {
      return res.status(400).json({ error: 'El proveedor no existe' });
    }
    if (proveedor.mercado !== d.mercado) {
      return res.status(400).json({ error: 'El proveedor no pertenece a ese mercado' });
    }

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await pool.query('select id from productos where id = any($1::int[])', [
      productoIds,
    ]);
    if (productosRes.rows.length !== productoIds.length) {
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }

    const hayPrecios = d.renglones.some((r) => r.precio_unitario != null);
    const total = hayPrecios
      ? d.renglones.reduce((acc, r) => acc + (r.precio_unitario ?? 0) * r.cantidad_compra, 0)
      : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // R1: si la compra sale de una lista (checklist del camionero), validar
      // la lista y sus renglones tildados antes de crear nada.
      let idsRenglonesLista: Set<number> = new Set();
      if (d.lista_id != null) {
        const listaRes = await client.query<{
          id: number;
          camionero_id: number;
          estado: string;
        }>('select id, camionero_id, estado from listas_compra where id = $1 for update', [
          d.lista_id,
        ]);
        const lista = listaRes.rows[0];
        if (!lista) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'La lista de compra no existe' });
        }
        if (req.usuario!.rol === 'camionero' && lista.camionero_id !== usuarioId) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Esa lista no es tuya' });
        }
        if (lista.estado === 'cerrada') {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Esa lista de compra ya fue enviada' });
        }

        const renglonesListaRes = await client.query<{ id: number }>(
          'select id from listas_compra_renglones where lista_id = $1',
          [d.lista_id]
        );
        const idsValidos = new Set(renglonesListaRes.rows.map((r) => r.id));
        idsRenglonesLista = new Set(
          d.renglones.map((r) => r.lista_renglon_id).filter((id): id is number => id != null)
        );
        for (const id of idsRenglonesLista) {
          if (!idsValidos.has(id)) {
            await client.query('ROLLBACK');
            return res
              .status(400)
              .json({ error: 'Hay un renglón tildado que no pertenece a esa lista' });
          }
        }
      }

      const compraRes = await client.query<CompraFila>(
        `insert into compras
           (fecha, mercado, proveedor_id, forma_pago, camionero_id, estado, total, uuid_cliente,
            lista_id, observaciones)
         values (current_date, $1, $2, $3, $4, 'enviada', $5, $6, $7, $8)
         returning *`,
        [
          d.mercado,
          d.proveedor_id,
          d.forma_pago,
          usuarioId,
          total,
          d.uuid_cliente,
          d.lista_id ?? null,
          d.observaciones ?? null,
        ]
      );
      const compra = compraRes.rows[0];

      for (const r of d.renglones) {
        await client.query(
          `insert into compras_renglones (compra_id, producto_id, cantidad_compra, precio_unitario)
           values ($1, $2, $3, $4)`,
          [compra.id, r.producto_id, r.cantidad_compra, r.precio_unitario ?? null]
        );
        if (r.lista_renglon_id != null) {
          await client.query(
            `update listas_compra_renglones
             set cantidad_comprada = $1, comprado = true, observacion = $2
             where id = $3`,
            [r.cantidad_compra, r.observacion ?? null, r.lista_renglon_id]
          );
        }
      }

      if (d.lista_id != null) {
        // Lo no tildado queda como está (comprado = false, "no conseguido").
        await client.query(`update listas_compra set estado = 'cerrada' where id = $1`, [
          d.lista_id,
        ]);
      }

      await guardarAdjunto(
        {
          entidad: 'compra',
          entidad_id: compra.id,
          nombre: d.foto.nombre,
          mime: d.foto.mime,
          buffer: fotoBuffer,
          usuario_id: usuarioId,
        },
        client
      );

      await client.query('COMMIT');
      return res.status(201).json(await construirRespuesta(compra));
    } catch (err: unknown) {
      await client.query('ROLLBACK');
      // Carrera: dos reintentos de sync llegaron casi juntos con el mismo
      // uuid_cliente. El unique de la columna frenó al segundo: devolvemos
      // la que quedó insertada por el primero.
      if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
        const yaExiste = await buscarPorUuid(d.uuid_cliente);
        if (yaExiste) {
          return res.status(200).json(await construirRespuesta(yaExiste));
        }
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Error creando compra:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/compras/:id/validar — Admin/Dueño corrige precio/cantidad contra
// la foto del ticket y valida. En una transacción: (a) actualiza cada
// renglón (cantidad_compra corregida, precio_validado, factor_usado tomado
// de productos.factor_conversion en este momento); (b) genera un
// movimiento_stock `ingreso_compra` por renglón en la sucursal Central,
// convertido a unidad de venta; (c) si la compra es a cuenta corriente,
// genera la deuda con el proveedor por el total validado.
//
// flete_total (R0, compras "directo de campo"): se reparte entre los
// renglones a prorrata de bultos (cantidad_compra), no de valor — así es
// como se cobra el flete en la práctica ("flete por bulto", ver
// la base de productos), y entra al precio_unitario del movimiento para
// que el costo por kg no quede mentido. No se suma a `total`/la deuda con
// el proveedor: el flete se le paga al camión, no al puesto.
router.put('/:id/validar', requiereRol(...ROLES_VALIDAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = validarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const compraRes = await client.query<CompraFila>('select * from compras where id = $1 for update', [
      id,
    ]);
    const compra = compraRes.rows[0];
    if (!compra) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compra no encontrada' });
    }
    if (compra.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'La compra está anulada' });
    }
    if (compra.estado !== 'enviada') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Solo se puede validar una compra en estado enviada' });
    }

    const renglonesRes = await client.query<{
      id: number;
      producto_id: number;
      factor_conversion: string;
      precio_minorista: string;
      precio_bulto: string | null;
      precio_deposito: string | null;
      oferta: string | null;
    }>(
      `select r.id, r.producto_id, p.factor_conversion,
              p.precio_minorista, p.precio_bulto, p.precio_deposito, p.oferta
       from compras_renglones r
       join productos p on p.id = r.producto_id
       where r.compra_id = $1`,
      [id]
    );
    const renglonesActuales = renglonesRes.rows;
    const idsActuales = new Set(renglonesActuales.map((r) => r.id));
    const idsBody = new Set(d.renglones.map((r) => r.id));
    const faltaAlguno =
      idsActuales.size !== idsBody.size || [...idsActuales].some((rid) => !idsBody.has(rid));
    if (faltaAlguno) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Mandá todos los renglones de la compra para validar' });
    }

    const centralRes = await client.query<{ id: number }>(
      'select id from sucursales where es_central = true limit 1'
    );
    const centralId = centralRes.rows[0]?.id;
    if (!centralId) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'No hay una sucursal marcada como Central' });
    }

    const fleteTotal = d.flete_total ?? 0;
    const totalBultos = d.renglones.reduce((acc, r) => acc + r.cantidad_compra, 0);

    let totalDeuda = 0;
    for (const rBody of d.renglones) {
      const actual = renglonesActuales.find((r) => r.id === rBody.id)!;
      const factor = Number(actual.factor_conversion);
      const cantidadMovimiento = rBody.cantidad_compra * factor;
      const fleteProporcional =
        totalBultos > 0 ? (fleteTotal * rBody.cantidad_compra) / totalBultos : 0;
      const precioUnitarioMovimiento =
        (rBody.cantidad_compra * rBody.precio_validado + fleteProporcional) / cantidadMovimiento;
      totalDeuda += rBody.cantidad_compra * rBody.precio_validado;

      await client.query(
        `update compras_renglones
         set cantidad_compra = $1, precio_validado = $2, factor_usado = $3
         where id = $4`,
        [rBody.cantidad_compra, rBody.precio_validado, factor, rBody.id]
      );

      await client.query(
        `insert into movimientos_stock
           (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
         values ('ingreso_compra', $1, $2, $3, $4, $5, 'compra', $6)`,
        [centralId, actual.producto_id, cantidadMovimiento, precioUnitarioMovimiento, usuarioId, id]
      );

      // R2: si este renglón trae precio de venta y/o promo, el Dueño los está
      // fijando acá mismo, mirando el costo que acaba de validar. Se
      // actualiza el producto y se deja la fila de precios_historial de cada
      // campo numérico que efectivamente cambió — mismo criterio que
      // PUT /api/productos/:id. `oferta` es texto libre (no entra en
      // precios_historial, que solo guarda valores numéricos), igual que ya
      // pasa al editarla desde Tablero → Productos.
      if (
        rBody.precio_minorista !== undefined ||
        rBody.precio_bulto !== undefined ||
        rBody.precio_deposito !== undefined ||
        rBody.oferta !== undefined
      ) {
        const nuevoMinorista = rBody.precio_minorista ?? Number(actual.precio_minorista);
        const nuevoBulto = rBody.precio_bulto !== undefined ? rBody.precio_bulto : actual.precio_bulto;
        const nuevoDeposito =
          rBody.precio_deposito !== undefined ? rBody.precio_deposito : actual.precio_deposito;
        const nuevaOferta = rBody.oferta !== undefined ? rBody.oferta : actual.oferta;

        await client.query(
          `update productos
           set precio_minorista = $1, precio_bulto = $2, precio_deposito = $3, oferta = $4
           where id = $5`,
          [nuevoMinorista, nuevoBulto, nuevoDeposito, nuevaOferta, actual.producto_id]
        );

        const cambiosPrecio: Array<[string, number, number]> = [
          ['precio_minorista', Number(actual.precio_minorista), Number(nuevoMinorista)],
          ['precio_bulto', Number(actual.precio_bulto ?? 0), Number(nuevoBulto ?? 0)],
          ['precio_deposito', Number(actual.precio_deposito ?? 0), Number(nuevoDeposito ?? 0)],
        ];
        for (const [campo, anterior, nuevo] of cambiosPrecio) {
          if (anterior !== nuevo) {
            await client.query(
              `insert into precios_historial (producto_id, campo, valor_anterior, valor_nuevo, usuario_id)
               values ($1, $2, $3, $4, $5)`,
              [actual.producto_id, campo, anterior, nuevo, usuarioId]
            );
          }
        }
      }
    }

    await client.query(
      `update compras
       set estado = 'validada', validada_por = $1, validada_en = now(), total = $2, flete_total = $3
       where id = $4`,
      [usuarioId, totalDeuda, fleteTotal, id]
    );

    if (compra.forma_pago === 'cuenta_corriente') {
      const vencimiento = new Date();
      vencimiento.setDate(vencimiento.getDate() + DIAS_VENCIMIENTO_PROVEEDOR);
      const vencimientoIso = vencimiento.toISOString().slice(0, 10);

      await client.query(
        `insert into cuentas_corrientes_proveedores
           (proveedor_id, tipo, importe, referencia_tipo, referencia_id, fecha, vencimiento, creado_por)
         values ($1, 'deuda', $2, 'compra', $3, current_date, $4, $5)`,
        [compra.proveedor_id, totalDeuda, id, vencimientoIso, usuarioId]
      );
    }

    await client.query('COMMIT');
    const { rows } = await pool.query<CompraFila>('select * from compras where id = $1', [id]);
    res.json(await construirRespuesta(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error validando compra:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// PUT /api/compras/:id/descarga — Cajero (o Dueño/Admin) registra lo que
// efectivamente bajó del camión, renglón por renglón. Si difiere de
// cantidad_compra, la diferencia queda visible en la propia compra; S3 NO
// ajusta stock por esto (ver docs/handoff/S3.md).
router.put('/:id/descarga', requiereRol(...ROLES_DESCARGA), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = descargaSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const compraRes = await client.query<CompraFila>('select * from compras where id = $1 for update', [
      id,
    ]);
    const compra = compraRes.rows[0];
    if (!compra) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compra no encontrada' });
    }
    if (compra.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'La compra está anulada' });
    }

    const renglonesRes = await client.query<{ id: number }>(
      'select id from compras_renglones where compra_id = $1',
      [id]
    );
    const idsValidos = new Set(renglonesRes.rows.map((r) => r.id));
    for (const r of d.renglones) {
      if (!idsValidos.has(r.id)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Hay un renglón que no pertenece a esta compra' });
      }
    }

    for (const r of d.renglones) {
      await client.query('update compras_renglones set cantidad_descargada = $1 where id = $2', [
        r.cantidad_descargada,
        r.id,
      ]);
    }

    await client.query(
      'update compras set descarga_confirmada_por = $1, descarga_confirmada_en = now() where id = $2',
      [usuarioId, id]
    );

    await client.query('COMMIT');
    const { rows } = await pool.query<CompraFila>('select * from compras where id = $1', [id]);
    const completa = await construirRespuesta(rows[0]);
    res.json(req.usuario!.rol === 'cajero' ? paraCajero(completa) : completa);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error confirmando descarga:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// POST /api/compras/:id/anular — Dueño/Admin, con motivo obligatorio. Nunca
// borra: si la compra estaba validada, genera un movimiento contrario por
// cada movimiento de ingreso (misma cantidad en negativo, referencia_tipo
// 'anulacion_compra') y anula la deuda generada (si la había). Si todavía
// no estaba validada, solo marca la compra como anulada.
router.post('/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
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

    const compraRes = await client.query<CompraFila>('select * from compras where id = $1 for update', [
      id,
    ]);
    const compra = compraRes.rows[0];
    if (!compra) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compra no encontrada' });
    }
    if (compra.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'La compra ya está anulada' });
    }

    if (compra.estado === 'validada') {
      const movimientosRes = await client.query<{
        sucursal_id: number;
        producto_id: number;
        cantidad: string;
        precio_unitario: string | null;
      }>(
        `select sucursal_id, producto_id, cantidad, precio_unitario
         from movimientos_stock
         where referencia_tipo = 'compra' and referencia_id = $1
           and tipo = 'ingreso_compra' and not anulado`,
        [id]
      );

      for (const m of movimientosRes.rows) {
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('ingreso_compra', $1, $2, $3, $4, $5, 'anulacion_compra', $6)`,
          [m.sucursal_id, m.producto_id, -Number(m.cantidad), m.precio_unitario, usuarioId, id]
        );
      }

      await client.query(
        `update cuentas_corrientes_proveedores
         set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
         where referencia_tipo = 'compra' and referencia_id = $3 and tipo = 'deuda' and not anulado`,
        [usuarioId, motivo, id]
      );
    }

    await client.query(
      `update compras
       set estado = 'anulada', anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, motivo, id]
    );

    await client.query('COMMIT');
    registrarAuditoriaGlobal({
      tipo: 'anulacion',
      usuario_id: usuarioId,
      rol: req.usuario!.rol,
      ip: req.ip ?? null,
      entidad: 'compra',
      entidad_id: id,
      detalle: motivo,
    });
    const { rows } = await pool.query<CompraFila>('select * from compras where id = $1', [id]);
    res.json(await construirRespuesta(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error anulando compra:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
