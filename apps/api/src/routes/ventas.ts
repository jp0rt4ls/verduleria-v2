import bcrypt from 'bcryptjs';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Vendedora carga ventas — "si el dueño está cargando ventas o compras, el
// sistema falló" (docs/negocio.md § Dueño). F7 · Punto 1: el mayorista ya no
// es un rol aparte, es el permiso `puede_vender_mayorista` de una Vendedora
// (ver más abajo). Encargada y Dueño/Admin solo leen (oversight); anular es
// Vendedora (con PIN de Encargada, o — F7 · Punto 2 — contraseña de Admin/
// Dueño si su sucursal no tiene Encargada, como Casa Central) o Dueño/Admin
// (autoridad propia, sin PIN).
const ROLES_VENDER = ['vendedora'] as const;
// C1: Cajero lee todas (solo lectura, "Registros del día" de /caja) — mismo
// filtro por sucursal_id/fecha que ya tenía Dueño/Admin, cae en la misma
// rama del `else` de abajo.
const ROLES_LECTURA = ['vendedora', 'encargada', 'dueno', 'admin', 'cajero'] as const;
const ROLES_ANULAR = ['vendedora', 'dueno', 'admin'] as const;

// V1: el Mayorista puede tipear un precio distinto al de lista por renglón —
// motivo obligatorio (validado más abajo) cuando `precio_unitario` viene y
// difiere del precio de lista vigente. La Vendedora nunca manda estos tres
// campos (S6 sigue fijo al precio de lista, ver Mostrador.tsx).
const renglonSchema = z.object({
  producto_id: z.number().int().positive('Falta el producto en un renglón'),
  cantidad: z.number().positive('La cantidad tiene que ser mayor a cero'),
  precio_unitario: z.number().positive('El precio tiene que ser mayor a cero').optional(),
  motivo_precio: z.enum(['se_pasa', 'volumen_mayorista', 'otro']).optional(),
  motivo_texto: z.string().trim().optional(),
});

const crearVentaSchema = z.object({
  fecha: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha tiene que ser AAAA-MM-DD')
    .optional(),
  cliente_id: z.number().int().positive().nullable().optional(),
  medio_pago: z.enum(['efectivo', 'transferencia', 'tarjeta', 'qr'], {
    errorMap: () => ({ message: 'El medio de pago tiene que ser efectivo, transferencia, tarjeta o qr' }),
  }),
  renglones: z.array(renglonSchema).min(1, 'Agregá al menos un renglón'),
});

// `pin` solo lo manda la Vendedora: se valida contra la contraseña de una
// Encargada de su sucursal, o — F7 · Punto 2, sucursales sin Encargada como
// Casa Central — contra la de un Dueño o Admin. Dueño/Admin anulan directo,
// sin PIN.
const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
  pin: z.string().min(1).optional(),
});

interface VentaFila {
  id: number;
  numero: string;
  sucursal_id: number;
  vendedora_id: number;
  cliente_id: number | null;
  fecha: string;
  fecha_hora: string;
  medio_pago: string;
  total: string;
  anulado: boolean;
  anulado_por: number | null;
  anulado_en: string | null;
  motivo_anulacion: string | null;
}

// `mostrarCosto`: la Vendedora sin permiso mayorista nunca ve el costo ni el
// precio de lista de referencia ni el motivo del precio especial — eso es
// información de quien tiene `puede_vender_mayorista`, o de Dueño/Admin. Se
// filtra acá (no solo en el front) para que no viaje en la respuesta.
async function construirDetalle(venta: VentaFila, mostrarCosto = true) {
  const [renglones, cabecera] = await Promise.all([
    pool.query(
      `select r.id, r.producto_id, p.nombre as producto_nombre, p.unidad_venta,
              r.cantidad, r.precio_unitario, r.precio_lista, r.costo_unitario,
              r.motivo_precio, r.motivo_texto
       from ventas_renglones r
       join productos p on p.id = r.producto_id
       where r.venta_id = $1
       order by r.id`,
      [venta.id]
    ),
    pool.query(
      `select u.nombre as vendedora_nombre, s.nombre as sucursal_nombre,
              c.nombre as cliente_nombre, c.telefono as cliente_telefono
       from usuarios u
       join sucursales s on s.id = $2
       left join clientes c on c.id = $3
       where u.id = $1`,
      [venta.vendedora_id, venta.sucursal_id, venta.cliente_id]
    ),
  ]);
  const renglonesFiltrados = mostrarCosto
    ? renglones.rows
    : renglones.rows.map(({ precio_lista, costo_unitario, motivo_precio, motivo_texto, ...resto }) => resto);
  return {
    ...venta,
    vendedora_nombre: cabecera.rows[0]?.vendedora_nombre ?? null,
    sucursal_nombre: cabecera.rows[0]?.sucursal_nombre ?? null,
    cliente_nombre: cabecera.rows[0]?.cliente_nombre ?? null,
    cliente_telefono: cabecera.rows[0]?.cliente_telefono ?? null,
    renglones: renglonesFiltrados,
  };
}

// Correlativo por año, mismo patrón que pedidos_sucursal.numero y
// listas_compra.numero_orden — V-AAAA-NNNNN, 5 dígitos (a diferencia de los
// otros dos, de 4).
async function generarNumero(client: PoolClient, fecha: string): Promise<string> {
  const anio = fecha.slice(0, 4);
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`ventas_${anio}`]);
  const { rows } = await client.query<{ numero: string }>(
    `select numero from ventas where numero like $1 order by numero desc limit 1`,
    [`V-${anio}-%`]
  );
  const ultimo = rows[0]?.numero;
  const siguiente = ultimo ? Number(ultimo.slice(-5)) + 1 : 1;
  return `V-${anio}-${String(siguiente).padStart(5, '0')}`;
}

// POST /api/ventas — Vendedora. La sucursal sale siempre del JWT, nunca del
// body (mismo criterio que "Se tira" y los pedidos de sucursal). El precio
// de cada renglón es el `precio_minorista` de la lista al momento de vender
// (se guarda en el renglón y en el movimiento, no se recalcula después).
router.post('/', requiereRol(...ROLES_VENDER), async (req, res) => {
  const parsed = crearVentaSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }

  try {
    if (d.cliente_id != null) {
      const clienteRes = await pool.query<{ id: number; activo: boolean }>(
        'select id, activo from clientes where id = $1',
        [d.cliente_id]
      );
      const cliente = clienteRes.rows[0];
      if (!cliente || !cliente.activo) {
        return res.status(400).json({ error: 'El cliente no existe o está desactivado' });
      }
    }

    const productoIds = [...new Set(d.renglones.map((r) => r.producto_id))];
    const productosRes = await pool.query<{
      id: number;
      precio_minorista: string;
      precio_costo: string;
      factor_conversion: string;
      activo: boolean;
    }>(
      'select id, precio_minorista, precio_costo, factor_conversion, activo from productos where id = any($1::int[])',
      [productoIds]
    );
    if (productosRes.rows.length !== productoIds.length) {
      return res.status(400).json({ error: 'Hay un producto que no existe en algún renglón' });
    }
    if (productosRes.rows.some((p) => !p.activo)) {
      return res.status(400).json({ error: 'Hay un producto inactivo en algún renglón' });
    }
    const mapaProductos = new Map(productosRes.rows.map((p) => [p.id, p]));

    // V1: quien tiene `puede_vender_mayorista` puede pisar el precio de lista
    // por renglón; la Vendedora sin ese permiso nunca manda `precio_unitario`,
    // así que siempre queda el de lista (mismo comportamiento de antes de V1).
    // F7 · Punto 1: el permiso viaja en el JWT, ya no depende de un rol aparte.
    const esMayorista = usuario.puede_vender_mayorista === true;
    if (!esMayorista && d.renglones.some((r) => r.precio_unitario != null)) {
      return res
        .status(403)
        .json({ error: 'Solo quien puede vender a precio libre (mayorista) puede cambiar el precio de un renglón' });
    }
    for (const r of d.renglones) {
      const producto = mapaProductos.get(r.producto_id)!;
      const precioLista = Number(producto.precio_minorista);
      const precioAplicado = esMayorista && r.precio_unitario != null ? r.precio_unitario : precioLista;
      if (esMayorista && precioAplicado !== precioLista) {
        if (!r.motivo_precio) {
          return res
            .status(400)
            .json({ error: 'Elegí un motivo: el precio de este renglón es distinto al de lista' });
        }
        if (r.motivo_precio === 'otro' && (!r.motivo_texto || r.motivo_texto.length < 3)) {
          return res.status(400).json({ error: 'Contá en al menos 3 caracteres cuál es el motivo' });
        }
      }
    }

    const fecha = d.fecha ?? new Date().toISOString().slice(0, 10);
    const total = d.renglones.reduce((acc, r) => {
      const producto = mapaProductos.get(r.producto_id)!;
      const precioAplicado = esMayorista && r.precio_unitario != null ? r.precio_unitario : Number(producto.precio_minorista);
      return acc + r.cantidad * precioAplicado;
    }, 0);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const numero = await generarNumero(client, fecha);

      const ventaRes = await client.query<VentaFila>(
        `insert into ventas (numero, sucursal_id, vendedora_id, cliente_id, fecha, medio_pago, total)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning *`,
        [numero, usuario.sucursal_id, usuario.id, d.cliente_id ?? null, fecha, d.medio_pago, total]
      );
      const venta = ventaRes.rows[0];

      for (const r of d.renglones) {
        const producto = mapaProductos.get(r.producto_id)!;
        const precioLista = Number(producto.precio_minorista);
        const precioUnitario = esMayorista && r.precio_unitario != null ? r.precio_unitario : precioLista;
        // [#24] Costo vigente EN ESTE MOMENTO (no el de hoy si se consulta
        // después): el margen real de S11 y el margen bruto de /tv se
        // calculan con este costo histórico, no con productos.precio_costo
        // del día en que se mira el reporte. V1: también se congela
        // `precio_lista` para poder mostrar la diferencia después.
        const factor = Number(producto.factor_conversion);
        const costoUnitario = factor > 0 ? Number(producto.precio_costo) / factor : null;
        const motivoPrecio = esMayorista && precioUnitario !== precioLista ? r.motivo_precio ?? null : null;
        const motivoTexto = motivoPrecio === 'otro' ? r.motivo_texto ?? null : null;
        await client.query(
          `insert into ventas_renglones
             (venta_id, producto_id, cantidad, precio_unitario, costo_unitario, costo_estimado, precio_lista, motivo_precio, motivo_texto)
           values ($1, $2, $3, $4, $5, false, $6, $7, $8)`,
          [venta.id, r.producto_id, r.cantidad, precioUnitario, costoUnitario, precioLista, motivoPrecio, motivoTexto]
        );
        await client.query(
          `insert into movimientos_stock
             (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
           values ('venta', $1, $2, $3, $4, $5, 'venta', $6)`,
          [usuario.sucursal_id, r.producto_id, -r.cantidad, precioUnitario, usuario.id, venta.id]
        );

        // V1 punto 7: cada renglón vendido por debajo del costo también
        // queda en la auditoría de SEC1, además de en el renglón mismo.
        if (esMayorista && costoUnitario != null && precioUnitario < costoUnitario) {
          const perdidaRenglon = (costoUnitario - precioUnitario) * r.cantidad;
          registrarAuditoriaGlobal({
            tipo: 'venta_bajo_costo',
            usuario_id: usuario.id,
            rol: usuario.rol,
            ip: req.ip ?? null,
            entidad: 'venta',
            entidad_id: venta.id,
            detalle: `Producto ${r.producto_id}: $${precioUnitario} vs costo $${costoUnitario.toFixed(2)} — pérdida $${perdidaRenglon.toFixed(2)}`,
          });
        }
      }

      await client.query('COMMIT');
      res.status(201).json(await construirDetalle(venta, usuario.rol !== 'vendedora' || esMayorista));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Error creando venta:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/ventas?fecha=&sucursal_id=&cliente_id= — Vendedora: siempre hoy y
// su propia sucursal (ignora lo que mande), "ve su caja del día"
// (docs/negocio.md). Encargada: siempre su sucursal, cualquier fecha. Dueño/
// admin: todas, con los tres filtros opcionales de verdad.
router.get('/', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const usuario = req.usuario!;
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  if (usuario.rol === 'vendedora') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`v.sucursal_id = $${valores.length}`);
    condiciones.push(`v.fecha = current_date`);
  } else if (usuario.rol === 'encargada') {
    if (usuario.sucursal_id == null) {
      return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
    }
    valores.push(usuario.sucursal_id);
    condiciones.push(`v.sucursal_id = $${valores.length}`);
    const fq = req.query.fecha;
    if (typeof fq === 'string' && fq.trim()) {
      valores.push(fq);
      condiciones.push(`v.fecha = $${valores.length}`);
    }
  } else {
    const sq = req.query.sucursal_id;
    if (typeof sq === 'string' && sq.trim()) {
      const sucursalId = Number(sq);
      if (!Number.isInteger(sucursalId)) {
        return res.status(400).json({ error: 'sucursal_id inválido' });
      }
      valores.push(sucursalId);
      condiciones.push(`v.sucursal_id = $${valores.length}`);
    }
    const fq = req.query.fecha;
    if (typeof fq === 'string' && fq.trim()) {
      valores.push(fq);
      condiciones.push(`v.fecha = $${valores.length}`);
    }
  }

  const cq = req.query.cliente_id;
  if (typeof cq === 'string' && cq.trim()) {
    const clienteId = Number(cq);
    if (!Number.isInteger(clienteId)) {
      return res.status(400).json({ error: 'cliente_id inválido' });
    }
    valores.push(clienteId);
    condiciones.push(`v.cliente_id = $${valores.length}`);
  }

  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query<VentaFila>(
      `select v.* from ventas v ${where} order by v.fecha_hora desc, v.id desc`,
      valores
    );
    const mostrarCosto = usuario.rol !== 'vendedora' || usuario.puede_vender_mayorista === true;
    res.json(await Promise.all(rows.map((v) => construirDetalle(v, mostrarCosto))));
  } catch (err) {
    console.error('Error listando ventas:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/ventas/:id/anular — Vendedora (con PIN de una Encargada de su
// sucursal) o Dueño/Admin (autoridad propia, sin PIN). F7 · Punto 2: si la
// sucursal de la venta no tiene ninguna Encargada activa (Casa Central, que
// no tiene Encargada arriba), autoriza en cambio la contraseña de un Dueño o
// Admin — se sigue mandando en el mismo campo `pin` del body. Nunca borra:
// genera un movimiento contrario (misma cantidad en positivo) por cada
// renglón, referencia_tipo 'anulacion_venta' — el movimiento original de la
// venta nunca se toca ni se marca anulado (mismo criterio que anular una
// compra).
router.post('/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const ventaRes = await client.query<VentaFila>('select * from ventas where id = $1 for update', [id]);
    const venta = ventaRes.rows[0];
    if (!venta) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Venta no encontrada' });
    }
    if (usuario.rol === 'vendedora' && venta.sucursal_id !== usuario.sucursal_id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Esa venta no es de tu sucursal' });
    }
    if (venta.anulado) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Esta venta ya está anulada' });
    }

    if (usuario.rol === 'vendedora') {
      if (!d.pin) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Falta la contraseña de autorización' });
      }
      const encargadasRes = await client.query<{ password_hash: string }>(
        `select password_hash from usuarios where rol = 'encargada' and sucursal_id = $1 and activo`,
        [venta.sucursal_id]
      );
      if (encargadasRes.rows.length > 0) {
        let autorizado = false;
        for (const e of encargadasRes.rows) {
          if (await bcrypt.compare(d.pin, e.password_hash)) {
            autorizado = true;
            break;
          }
        }
        if (!autorizado) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'PIN de la Encargada incorrecto' });
        }
      } else {
        // F7 · Punto 2: sin Encargada en esta sucursal (Casa Central) — la
        // autoridad que confirma la anulación pasa a ser un Dueño o Admin.
        const autorizantesRes = await client.query<{ password_hash: string }>(
          `select password_hash from usuarios where rol in ('dueno', 'admin') and activo`
        );
        let autorizado = false;
        for (const a of autorizantesRes.rows) {
          if (await bcrypt.compare(d.pin, a.password_hash)) {
            autorizado = true;
            break;
          }
        }
        if (!autorizado) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Contraseña de Admin o Dueño incorrecta' });
        }
      }
    }

    const renglonesRes = await client.query<{ producto_id: number; cantidad: string; precio_unitario: string }>(
      'select producto_id, cantidad, precio_unitario from ventas_renglones where venta_id = $1',
      [id]
    );
    for (const r of renglonesRes.rows) {
      await client.query(
        `insert into movimientos_stock
           (tipo, sucursal_id, producto_id, cantidad, precio_unitario, usuario_id, referencia_tipo, referencia_id)
         values ('venta', $1, $2, $3, $4, $5, 'anulacion_venta', $6)`,
        [venta.sucursal_id, r.producto_id, Number(r.cantidad), r.precio_unitario, usuario.id, id]
      );
    }

    await client.query(
      `update ventas
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuario.id, d.motivo, id]
    );

    await client.query('COMMIT');
    registrarAuditoriaGlobal({
      tipo: 'anulacion',
      usuario_id: usuario.id,
      rol: usuario.rol,
      ip: req.ip ?? null,
      entidad: 'venta',
      entidad_id: id,
      detalle: d.motivo,
    });
    const { rows } = await pool.query<VentaFila>('select * from ventas where id = $1', [id]);
    res.json(await construirDetalle(rows[0], usuario.rol !== 'vendedora' || usuario.puede_vender_mayorista === true));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error anulando venta:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
