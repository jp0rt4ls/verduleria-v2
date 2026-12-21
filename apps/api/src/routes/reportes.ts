import { Router } from 'express';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Todo acá es solo lectura, para el Tablero del Dueño/Admin (S11). El resto
// de los números del tablero ("Ventas": caja de hoy y merma de la semana;
// "General": deuda a proveedores/clientes y tres de las cuatro alertas) se
// arman en el front combinando endpoints que ya existen (GET /api/ventas,
// GET /api/merma/semana, GET /api/cuentas-corrientes/*, GET
// /api/cierres-caja/resumen-central, GET /api/transferencias?estado=en_transito,
// GET /api/compras/por-validar) — no hacía falta duplicar esa lógica acá.
// Los dos números que no tenían un endpoint que los devolviera ya armados
// (margen real por producto, proyección de caja a 30 días) sí lo necesitan:
// viven acá. Cada consulta está documentada, con su SQL exacto, en
// docs/reportes.md (ENTREGA del paquete).
const ROLES_LECTURA = ['dueno', 'admin'] as const;

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function sumarDias(fechaIso: string, dias: number): string {
  const d = new Date(`${fechaIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// GET /api/reportes/margen-productos?desde=&hasta= — margen real por
// producto en el período (por defecto, los últimos 30 días): ingreso por
// venta menos costo de mercadería vendida menos merma confirmada, ambos
// valuados a costo. Devuelve todos los productos con movimiento en el
// período; el front recorta a top 10 / bottom 10 por margen (el paquete no
// pide un criterio de orden distinto).
//
// F3 [#24]: el costo de lo vendido usa `ventas_renglones.costo_unitario`, el
// costo vigente AL MOMENTO de cada venta (S6 lo guarda desde esta sesión) —
// una suba de costo posterior ya no cambia el margen de ventas pasadas. Las
// ventas cargadas antes de esta columna quedan con el costo de hoy como
// aproximación (`costo_estimado = true`, backfill de la migración de F3);
// `coalesce` con `productos.precio_costo/factor_conversion` de hoy es solo
// un resguardo por si alguna fila quedara sin costo_unitario. La merma sí es
// exacta: su importe ya quedó fijado en `movimientos_stock.precio_unitario`
// al confirmarla (S4), y se usa tal cual.
router.get('/margen-productos', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const hastaQ = req.query.hasta;
  const desdeQ = req.query.desde;
  const hasta = typeof hastaQ === 'string' && hastaQ.trim() ? hastaQ : hoyISO();
  const desde = typeof desdeQ === 'string' && desdeQ.trim() ? desdeQ : sumarDias(hasta, -30);
  if (!FECHA_RE.test(desde) || !FECHA_RE.test(hasta)) {
    return res.status(400).json({ error: 'Las fechas tienen que ser AAAA-MM-DD' });
  }

  try {
    const { rows } = await pool.query<{
      producto_id: number;
      producto_nombre: string;
      unidad_venta: string;
      cantidad_vendida: string;
      ingreso: string;
      costo_vendido: string;
      cantidad_merma: string;
      importe_merma: string;
    }>(
      `select p.id as producto_id, p.nombre as producto_nombre, p.unidad_venta,
              coalesce(v.cantidad, 0) as cantidad_vendida,
              coalesce(v.ingreso, 0) as ingreso,
              coalesce(v.costo, 0) as costo_vendido,
              coalesce(m.cantidad, 0) as cantidad_merma,
              coalesce(m.importe, 0) as importe_merma
       from productos p
       left join (
         select vr.producto_id,
                sum(vr.cantidad) as cantidad,
                sum(vr.cantidad * vr.precio_unitario) as ingreso,
                sum(vr.cantidad * coalesce(vr.costo_unitario, p2.precio_costo / nullif(p2.factor_conversion, 0), 0)) as costo
         from ventas_renglones vr
         join ventas v on v.id = vr.venta_id
         join productos p2 on p2.id = vr.producto_id
         where not v.anulado and v.fecha between $1 and $2
         group by vr.producto_id
       ) v on v.producto_id = p.id
       left join (
         select mm.producto_id,
                sum(mm.cantidad) as cantidad,
                sum(mm.cantidad * ms.precio_unitario) as importe
         from merma mm
         join movimientos_stock ms on ms.id = mm.movimiento_id
         where mm.estado = 'confirmada' and ms.fecha_hora::date between $1 and $2
         group by mm.producto_id
       ) m on m.producto_id = p.id
       where v.cantidad is not null or m.cantidad is not null
       order by p.nombre`,
      [desde, hasta]
    );

    const productos = rows.map((r) => {
      const cantidadVendida = Number(r.cantidad_vendida);
      const ingreso = Number(r.ingreso);
      const importeMerma = Number(r.importe_merma);
      const costoVendido = Number(r.costo_vendido);
      const margen = ingreso - costoVendido - importeMerma;
      return {
        producto_id: r.producto_id,
        producto_nombre: r.producto_nombre,
        unidad_venta: r.unidad_venta,
        cantidad_vendida: cantidadVendida,
        ingreso,
        costo_vendido: costoVendido,
        cantidad_merma: Number(r.cantidad_merma),
        importe_merma: importeMerma,
        margen,
        margen_pct: ingreso > 0 ? (margen / ingreso) * 100 : null,
      };
    });

    res.json({ desde, hasta, productos });
  } catch (err) {
    console.error('Error calculando margen por producto:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

interface MovCC {
  tipo: string;
  importe: string;
  fecha: string;
  vencimiento: string | null;
}

// FIFO simple, mismo criterio que `calcularSaldoYAntiguedad` de
// routes/cuentasCorrientes.ts (S9): el cobro/pago más viejo cancela la deuda
// más vieja. A diferencia de esa función (que solo necesita la antigüedad de
// la deuda MÁS vieja pendiente), acá hace falta CADA deuda que todavía tiene
// saldo, con su propio vencimiento — para poder ubicar cada peso pendiente en
// el día en que vence. No se reexporta esa función (queda privada en su
// archivo): la lógica es la misma, tres líneas, documentada en los dos
// lugares.
function pendientesPorVencimiento(
  movs: MovCC[],
  tipoReduccion: 'pago' | 'cobro'
): { vencimiento: string; importe: number }[] {
  const deudas = movs
    .filter((m) => m.tipo === 'deuda')
    .map((m) => ({ vencimiento: (m.vencimiento ?? m.fecha).slice(0, 10), importe: Number(m.importe) }))
    .sort((a, b) => (a.vencimiento < b.vencimiento ? -1 : a.vencimiento > b.vencimiento ? 1 : 0));
  let reducciones = movs
    .filter((m) => m.tipo === tipoReduccion)
    .reduce((acc, m) => acc + Number(m.importe), 0);

  const pendientes: { vencimiento: string; importe: number }[] = [];
  for (const d of deudas) {
    if (reducciones >= d.importe) {
      reducciones -= d.importe;
      continue;
    }
    pendientes.push({ vencimiento: d.vencimiento, importe: d.importe - reducciones });
    reducciones = 0;
  }
  return pendientes;
}

// GET /api/reportes/proyeccion-caja — cobros esperados de instituciones
// menos pagos esperados a proveedores, día por día, de hoy a hoy + 30 días
// corridos, con saldo acumulado. Se arma solo con lo que ya está cargado
// como deuda con vencimiento conocido (cuentas corrientes de S3/S8/S9): no
// proyecta ventas ni compras futuras, ni gastos recurrentes (alquiler,
// sueldos) — el paquete no pide simular eso y el sistema no tiene de dónde
// sacar esa estimación sin inventar un supuesto. Documentado en el handoff.
// Lo ya vencido (vencimiento anterior a hoy) se cuenta en el día de hoy: es
// plata ya exigible, no una proyección a futuro.
router.get('/proyeccion-caja', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const [proveedoresRes, clientesRes] = await Promise.all([
      pool.query<MovCC & { proveedor_id: number }>(
        `select proveedor_id, tipo, importe, fecha::text, vencimiento::text as vencimiento
         from cuentas_corrientes_proveedores where not anulado order by proveedor_id`
      ),
      pool.query<MovCC & { cliente_id: number }>(
        `select cliente_id, tipo, importe, fecha::text, vencimiento::text as vencimiento
         from cuentas_corrientes_clientes where not anulado order by cliente_id`
      ),
    ]);

    const porProveedor = new Map<number, MovCC[]>();
    for (const m of proveedoresRes.rows) {
      if (!porProveedor.has(m.proveedor_id)) porProveedor.set(m.proveedor_id, []);
      porProveedor.get(m.proveedor_id)!.push(m);
    }
    const porCliente = new Map<number, MovCC[]>();
    for (const m of clientesRes.rows) {
      if (!porCliente.has(m.cliente_id)) porCliente.set(m.cliente_id, []);
      porCliente.get(m.cliente_id)!.push(m);
    }

    const hoy = hoyISO();
    const limite = sumarDias(hoy, 30);

    function acumularPorDia(pendientes: { vencimiento: string; importe: number }[], acc: Map<string, number>) {
      for (const p of pendientes) {
        const fecha = p.vencimiento < hoy ? hoy : p.vencimiento;
        if (fecha > limite) continue;
        acc.set(fecha, (acc.get(fecha) ?? 0) + p.importe);
      }
    }

    const cobrosPorDia = new Map<string, number>();
    for (const movs of porCliente.values()) acumularPorDia(pendientesPorVencimiento(movs, 'cobro'), cobrosPorDia);

    const pagosPorDia = new Map<string, number>();
    for (const movs of porProveedor.values()) acumularPorDia(pendientesPorVencimiento(movs, 'pago'), pagosPorDia);

    const dias: {
      fecha: string;
      cobros_esperados: number;
      pagos_esperados: number;
      saldo_dia: number;
      saldo_acumulado: number;
    }[] = [];
    let acumulado = 0;
    for (let i = 0; i <= 30; i++) {
      const fecha = sumarDias(hoy, i);
      const cobros = cobrosPorDia.get(fecha) ?? 0;
      const pagos = pagosPorDia.get(fecha) ?? 0;
      const saldoDia = cobros - pagos;
      acumulado += saldoDia;
      dias.push({ fecha, cobros_esperados: cobros, pagos_esperados: pagos, saldo_dia: saldoDia, saldo_acumulado: acumulado });
    }

    const totalCobros = [...cobrosPorDia.values()].reduce((a, b) => a + b, 0);
    const totalPagos = [...pagosPorDia.values()].reduce((a, b) => a + b, 0);

    res.json({
      desde: hoy,
      hasta: limite,
      dias,
      total_cobros_esperados: totalCobros,
      total_pagos_esperados: totalPagos,
      saldo_proyectado: totalCobros - totalPagos,
    });
  } catch (err) {
    console.error('Error armando la proyección de caja:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/reportes/precio-especial?desde=&hasta= — V1, tarjeta "Precio
// especial" del Tablero General: cuánto se rescató de la merma (motivo
// "se_pasa"), cuánto se resignó por volumen (motivo "volumen_mayorista",
// diferencia contra el precio de lista) y cuánto se vendió por debajo del
// costo (con quién lo hizo) — más los últimos 20 renglones con precio
// especial. Por defecto, los últimos 30 días, mismo criterio que
// margen-productos. Solo cuenta ventas no anuladas.
router.get('/precio-especial', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const hastaQ = req.query.hasta;
  const desdeQ = req.query.desde;
  const hasta = typeof hastaQ === 'string' && hastaQ.trim() ? hastaQ : hoyISO();
  const desde = typeof desdeQ === 'string' && desdeQ.trim() ? desdeQ : sumarDias(hasta, -30);
  if (!FECHA_RE.test(desde) || !FECHA_RE.test(hasta)) {
    return res.status(400).json({ error: 'Las fechas tienen que ser AAAA-MM-DD' });
  }

  try {
    const resumenRes = await pool.query<{
      rescatado_merma: string;
      resignado_volumen: string;
      bajo_costo_total: string;
      bajo_costo_cantidad: string;
    }>(
      `select
         coalesce(sum(vr.cantidad * vr.precio_unitario) filter (where vr.motivo_precio = 'se_pasa'), 0) as rescatado_merma,
         coalesce(sum((vr.precio_lista - vr.precio_unitario) * vr.cantidad) filter (where vr.motivo_precio = 'volumen_mayorista'), 0) as resignado_volumen,
         coalesce(sum((vr.costo_unitario - vr.precio_unitario) * vr.cantidad) filter (where vr.costo_unitario is not null and vr.precio_unitario < vr.costo_unitario), 0) as bajo_costo_total,
         count(*) filter (where vr.costo_unitario is not null and vr.precio_unitario < vr.costo_unitario) as bajo_costo_cantidad
       from ventas_renglones vr
       join ventas v on v.id = vr.venta_id
       where not v.anulado and v.fecha between $1 and $2`,
      [desde, hasta]
    );

    const quienesRes = await pool.query<{ usuario_id: number; usuario_nombre: string; cantidad: string }>(
      `select v.vendedora_id as usuario_id, u.nombre as usuario_nombre, count(*) as cantidad
       from ventas_renglones vr
       join ventas v on v.id = vr.venta_id
       join usuarios u on u.id = v.vendedora_id
       where not v.anulado and v.fecha between $1 and $2
         and vr.costo_unitario is not null and vr.precio_unitario < vr.costo_unitario
       group by v.vendedora_id, u.nombre
       order by cantidad desc`,
      [desde, hasta]
    );

    const ultimosRes = await pool.query<{
      renglon_id: number;
      producto_nombre: string;
      cantidad: string;
      precio_lista: string | null;
      precio_unitario: string;
      costo_unitario: string | null;
      motivo_precio: string | null;
      motivo_texto: string | null;
      usuario_nombre: string;
      fecha: string;
      fecha_hora: string;
    }>(
      `select vr.id as renglon_id, p.nombre as producto_nombre, vr.cantidad,
              vr.precio_lista, vr.precio_unitario, vr.costo_unitario,
              vr.motivo_precio, vr.motivo_texto, u.nombre as usuario_nombre,
              v.fecha::text, v.fecha_hora
       from ventas_renglones vr
       join ventas v on v.id = vr.venta_id
       join productos p on p.id = vr.producto_id
       join usuarios u on u.id = v.vendedora_id
       where not v.anulado and v.fecha between $1 and $2
         and (vr.motivo_precio is not null or (vr.costo_unitario is not null and vr.precio_unitario < vr.costo_unitario))
       order by v.fecha_hora desc
       limit 20`,
      [desde, hasta]
    );

    const resumen = resumenRes.rows[0];
    res.json({
      desde,
      hasta,
      rescatado_merma: Number(resumen.rescatado_merma),
      resignado_volumen: Number(resumen.resignado_volumen),
      bajo_costo_total: Number(resumen.bajo_costo_total),
      bajo_costo_cantidad: Number(resumen.bajo_costo_cantidad),
      bajo_costo_quienes: quienesRes.rows.map((r) => ({
        usuario_id: r.usuario_id,
        usuario_nombre: r.usuario_nombre,
        cantidad: Number(r.cantidad),
      })),
      ultimos: ultimosRes.rows.map((r) => ({
        renglon_id: r.renglon_id,
        producto_nombre: r.producto_nombre,
        cantidad: Number(r.cantidad),
        precio_lista: r.precio_lista != null ? Number(r.precio_lista) : null,
        precio_unitario: Number(r.precio_unitario),
        costo_unitario: r.costo_unitario != null ? Number(r.costo_unitario) : null,
        motivo_precio: r.motivo_precio,
        motivo_texto: r.motivo_texto,
        usuario_nombre: r.usuario_nombre,
        fecha: r.fecha,
        fecha_hora: r.fecha_hora,
      })),
    });
  } catch (err) {
    console.error('Error armando el reporte de precio especial:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
