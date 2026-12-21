import { Router } from 'express';
import { pool } from '../db';
import { requiereRolOTokenTv } from '../middleware/auth';

const router = Router();

// C2 · Tablero TV de la sala administrativa (docs/03-mapping.md, Fase 5).
// Un solo endpoint, GET /resumen, con los 6 paneles del paquete: la pantalla
// pollea esto cada 30 segundos (sin websockets, como pide el paquete) desde
// un televisor sin sesión (?token=, ver requiereRolOTokenTv) o desde la
// sesión de Dueño/Admin. Reusa las mismas tablas y el mismo criterio que
// S11 (docs/reportes.md) y C1 (rendiciones de caja) en vez de llamar esos
// endpoints por HTTP: los dos exigen un JWT de Dueño/Admin/Cajero, y acá
// también tiene que poder entrar el televisor sin sesión — reescribir el
// SQL acá adentro, con su propia auth, es más simple y no obliga a tocar la
// autenticación de rutas de sesiones ya cerradas. Todo en un puñado de
// consultas fijas en paralelo (nunca una por sucursal/producto/día), mismo
// criterio que dejó C1 después de medir el costo real de un N+1 contra
// Supabase (ver docs/handoff/C1.md § 9 "de varios segundos a medio
// segundo").
// F7 · Punto 3: `tv` es el rol de solo lectura del televisor con sesión
// propia (login con tv@ejemplo.test); Dueño/Admin lo siguen viendo desde
// "Tablero TV" en el menú, con su propio JWT.
const ROLES_TV = ['dueno', 'admin', 'tv'] as const;

interface SucursalFila {
  id: number;
  nombre: string;
}

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function sumarDias(fechaIso: string, dias: number): string {
  const d = new Date(`${fechaIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

const PEDIDOS_SUCURSAL_ESTADOS = ['pendiente', 'confirmado', 'en_reparto', 'entregado'] as const;

router.get('/resumen', requiereRolOTokenTv(...ROLES_TV), async (_req, res) => {
  try {
    const [
      sucursalesRes,
      ventasPorSucursalRes,
      ventasSemanaPasadaRes,
      pedidosSucursalRes,
      pedidosMayoristasRes,
      comprasRes,
      mermaHoyRes,
      mermaTop5Res,
      mermaPorSucursalRes,
      cierresHoyRes,
      umbralRes,
      ventasPorSemanaRes,
      ticketRes,
      margenRes,
      clientesNuevosRes,
    ] = await Promise.all([
      // Sucursales de venta (depósito no vende al público, F1).
      pool.query<SucursalFila>(
        `select id, nombre from sucursales where tipo = 'local' and activa order by nombre`
      ),
      // Panel 1 · Ventas de hoy por sucursal, con la hora de la última.
      pool.query<{ sucursal_id: number; total: string; ultima: string | null }>(
        `select s.id as sucursal_id,
                coalesce(sum(v.total), 0) as total,
                max(v.fecha_hora) as ultima
         from sucursales s
         left join ventas v
           on v.sucursal_id = s.id and v.fecha = current_date and not v.anulado
         where s.tipo = 'local' and s.activa
         group by s.id`
      ),
      // Panel 1 · comparación con el mismo día de la semana pasada.
      pool.query<{ total: string }>(
        `select coalesce(sum(total), 0) as total
         from ventas where fecha = current_date - interval '7 days' and not anulado`
      ),
      // Panel 2 · pedidos de sucursal de hoy, por estado.
      pool.query<{ estado: string; cantidad: string }>(
        `select estado, count(*) as cantidad
         from pedidos_sucursal where fecha = current_date group by estado`
      ),
      // Panel 2 · pedidos mayoristas del día, con estado.
      pool.query<{ numero: string; cliente_nombre: string; estado: string }>(
        `select pm.numero, c.nombre as cliente_nombre, pm.estado
         from pedidos_mayoristas pm
         join clientes c on c.id = pm.cliente_id
         where pm.fecha_pedido = current_date and not pm.anulado
         order by pm.creado_en desc`
      ),
      // Panel 3 · órdenes de compra del día: cuáles llegaron/validaron, costo total.
      pool.query<{
        id: number;
        mercado: string;
        proveedor_nombre: string;
        estado: string;
        total: string | null;
        validada: boolean;
        descargada: boolean;
        numero_orden: string | null;
      }>(
        `select co.id, co.mercado, p.nombre as proveedor_nombre, co.estado, co.total,
                (co.validada_en is not null) as validada,
                (co.descarga_confirmada_en is not null) as descargada,
                lc.numero_orden
         from compras co
         join proveedores p on p.id = co.proveedor_id
         left join listas_compra lc on lc.id = co.lista_id
         where co.fecha = current_date and not co.anulado
         order by co.creado_en desc`
      ),
      // Panel 4 · merma confirmada de hoy (importe, ya valuada a costo — S4).
      pool.query<{ importe: string }>(
        `select coalesce(sum(m.cantidad * ms.precio_unitario), 0) as importe
         from merma m join movimientos_stock ms on ms.id = m.movimiento_id
         where m.estado = 'confirmada' and ms.fecha_hora::date = current_date`
      ),
      // Panel 4 · top 5 productos de la semana (mismo criterio que GET /api/merma/semana).
      pool.query<{ producto_nombre: string; importe: string }>(
        `select p.nombre as producto_nombre, sum(m.cantidad * ms.precio_unitario) as importe
         from merma m
         join movimientos_stock ms on ms.id = m.movimiento_id
         join productos p on p.id = m.producto_id
         where m.estado = 'confirmada' and ms.fecha_hora >= now() - interval '7 days'
         group by p.id, p.nombre
         order by importe desc
         limit 5`
      ),
      // Panel 4 · merma de la semana por sucursal.
      pool.query<{ sucursal_nombre: string; importe: string }>(
        `select s.nombre as sucursal_nombre, sum(m.cantidad * ms.precio_unitario) as importe
         from merma m
         join movimientos_stock ms on ms.id = m.movimiento_id
         join sucursales s on s.id = m.sucursal_id
         where m.estado = 'confirmada' and ms.fecha_hora >= now() - interval '7 days'
         group by s.id, s.nombre
         order by importe desc`
      ),
      // Panel 5 · cierre `encargada` vigente de hoy por sucursal, con la
      // última revisión del Cajero (mismo shape que GET
      // /api/cierres-caja/rendiciones de C1, sin el historial de correcciones
      // — acá solo hace falta el estado de hoy, no el detalle).
      pool.query<{ sucursal_id: number; diferencia: string; estado: string | null }>(
        `select c.sucursal_id, c.diferencia,
                (select r.estado from revisiones_caja r
                 where r.cierre_id = c.id order by r.fecha_hora desc limit 1) as estado
         from cierres_caja c
         where c.fecha = current_date and c.nivel = 'encargada' and c.vigente`
      ),
      pool.query<{ valor: string }>(
        `select valor from configuracion where clave = 'umbral_diferencia_caja'`
      ),
      // Panel 6 · ventas de las últimas 4 semanas, agrupadas de a 7 días
      // corridos (width_bucket sobre "días de antigüedad", todo en SQL para
      // no arrastrar corrimientos de huso horario entre Node y Postgres —
      // mismo criterio que dejó anotado cierresCaja.ts, S7/C1).
      pool.query<{ semana_idx: number; total: string }>(
        `select width_bucket(current_date - fecha, 0, 28, 4) as semana_idx, sum(total) as total
         from ventas
         where fecha > current_date - interval '28 days' and fecha <= current_date and not anulado
         group by semana_idx`
      ),
      // Panel 6 · ticket promedio de las últimas 4 semanas.
      pool.query<{ cantidad: string; total: string }>(
        `select count(*) as cantidad, coalesce(sum(total), 0) as total
         from ventas
         where fecha > current_date - interval '28 days' and fecha <= current_date and not anulado`
      ),
      // Panel 6 · margen bruto estimado = ventas − costo de lo vendido
      // (sin restar merma, a diferencia de GET /api/reportes/margen-productos
      // de S11 — acá el paquete pide el margen bruto de las últimas 4
      // semanas, no el margen "real" producto por producto). F3 [#24]: el
      // costo usa vr.costo_unitario (el vigente al momento de cada venta),
      // no productos.precio_costo de hoy — mismo criterio que S11.
      pool.query<{ ingreso: string; costo: string }>(
        `select coalesce(sum(vr.cantidad * vr.precio_unitario), 0) as ingreso,
                coalesce(sum(vr.cantidad * coalesce(vr.costo_unitario, p.precio_costo / nullif(p.factor_conversion, 0), 0)), 0) as costo
         from ventas_renglones vr
         join ventas v on v.id = vr.venta_id
         join productos p on p.id = vr.producto_id
         where not v.anulado and v.fecha > current_date - interval '28 days' and v.fecha <= current_date`
      ),
      // Panel 6 · clientes nuevos de la semana.
      pool.query<{ cantidad: string }>(
        `select count(*) as cantidad from clientes where creado_en >= now() - interval '7 days'`
      ),
    ]);

    // Panel 1 · Ventas de hoy en tiempo real -----------------------------
    const mapaVentas = new Map(ventasPorSucursalRes.rows.map((r) => [r.sucursal_id, r]));
    const ventasPorSucursal = sucursalesRes.rows.map((s) => {
      const fila = mapaVentas.get(s.id);
      return {
        sucursal_id: s.id,
        sucursal_nombre: s.nombre,
        total_hoy: Number(fila?.total ?? 0),
        ultima_venta_hora: fila?.ultima ?? null,
      };
    });
    const totalHoy = ventasPorSucursal.reduce((acc, s) => acc + s.total_hoy, 0);
    const totalSemanaPasada = Number(ventasSemanaPasadaRes.rows[0]?.total ?? 0);
    const variacionPct = totalSemanaPasada > 0 ? ((totalHoy - totalSemanaPasada) / totalSemanaPasada) * 100 : null;

    // Panel 2 · Pedidos y reparto -----------------------------------------
    const contadoresPedidos: Record<string, number> = Object.fromEntries(
      PEDIDOS_SUCURSAL_ESTADOS.map((e) => [e, 0])
    );
    for (const r of pedidosSucursalRes.rows) {
      contadoresPedidos[r.estado] = Number(r.cantidad);
    }

    // Panel 3 · Compras de hoy ---------------------------------------------
    const compras = comprasRes.rows.map((r) => ({
      id: r.id,
      mercado: r.mercado,
      proveedor_nombre: r.proveedor_nombre,
      estado: r.estado,
      total: r.total != null ? Number(r.total) : null,
      validada: r.validada,
      descargada: r.descargada,
      numero_orden: r.numero_orden,
    }));
    const costoTotalCompras = compras.filter((c) => c.validada).reduce((acc, c) => acc + (c.total ?? 0), 0);

    // Panel 4 · Merma --------------------------------------------------------
    const mermaSemanaPorSucursal = mermaPorSucursalRes.rows.map((r) => ({
      sucursal_nombre: r.sucursal_nombre,
      importe: Number(r.importe),
    }));
    const mermaSemanaTotal = mermaSemanaPorSucursal.reduce((acc, r) => acc + r.importe, 0);

    // Panel 5 · Cajas ----------------------------------------------------
    const umbral = (() => {
      const valor = Number(umbralRes.rows[0]?.valor ?? NaN);
      return Number.isFinite(valor) ? valor : 5000;
    })();
    const mapaCierres = new Map(cierresHoyRes.rows.map((c) => [c.sucursal_id, c]));
    const cajas = sucursalesRes.rows.map((s) => {
      const cierre = mapaCierres.get(s.id);
      if (!cierre) {
        return {
          sucursal_id: s.id,
          sucursal_nombre: s.nombre,
          estado: 'sin_cerrar' as const,
          diferencia: null as number | null,
          diferencia_supera_umbral: false,
        };
      }
      const diferencia = Number(cierre.diferencia);
      return {
        sucursal_id: s.id,
        sucursal_nombre: s.nombre,
        estado: (cierre.estado ?? 'cerrado') as 'cerrado' | 'revisado' | 'observado',
        diferencia,
        diferencia_supera_umbral: Math.abs(diferencia) > umbral,
      };
    });

    // Panel 6 · Cómo va el negocio ----------------------------------------
    const hoy = hoyISO();
    const mapaSemanas = new Map(ventasPorSemanaRes.rows.map((r) => [Number(r.semana_idx), Number(r.total)]));
    const semanas: { desde: string; hasta: string; total: number }[] = [];
    for (let i = 3; i >= 0; i--) {
      const hasta = sumarDias(hoy, -7 * i);
      const desde = sumarDias(hoy, -7 * i - 6);
      semanas.push({ desde, hasta, total: mapaSemanas.get(i + 1) ?? 0 });
    }
    const cantidadVentasPeriodo = Number(ticketRes.rows[0]?.cantidad ?? 0);
    const totalVentasPeriodo = Number(ticketRes.rows[0]?.total ?? 0);
    const ticketPromedio = cantidadVentasPeriodo > 0 ? totalVentasPeriodo / cantidadVentasPeriodo : 0;
    const margenBruto = Number(margenRes.rows[0]?.ingreso ?? 0) - Number(margenRes.rows[0]?.costo ?? 0);
    const clientesNuevosSemana = Number(clientesNuevosRes.rows[0]?.cantidad ?? 0);

    res.json({
      generado_en: new Date().toISOString(),
      ventas: {
        total_hoy: totalHoy,
        total_semana_pasada: totalSemanaPasada,
        variacion_pct: variacionPct,
        por_sucursal: ventasPorSucursal,
      },
      pedidos: {
        sucursal: contadoresPedidos,
        mayoristas: pedidosMayoristasRes.rows,
      },
      compras: {
        total_hoy: compras.length,
        validadas_hoy: compras.filter((c) => c.validada).length,
        costo_total: costoTotalCompras,
        detalle: compras,
      },
      merma: {
        hoy: Number(mermaHoyRes.rows[0]?.importe ?? 0),
        semana: mermaSemanaTotal,
        top5: mermaTop5Res.rows.map((r) => ({ producto_nombre: r.producto_nombre, importe: Number(r.importe) })),
        por_sucursal: mermaSemanaPorSucursal,
      },
      cajas: {
        umbral_diferencia: umbral,
        sucursales: cajas,
      },
      negocio: {
        semanas,
        ticket_promedio: ticketPromedio,
        clientes_nuevos_semana: clientesNuevosSemana,
        margen_bruto: margenBruto,
      },
    });
  } catch (err) {
    console.error('Error armando el resumen de /tv:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
