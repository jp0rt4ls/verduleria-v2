import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { exportarCSV } from '../../utilidades/exportarExcel';
import { formatoNumero, formatearPesos } from '../../utilidades/formato';

type Bucket = 'al_dia' | '0-30' | '30-60' | '+60' | null;

interface CuentaProveedor {
  proveedor_id: number;
  proveedor_nombre: string;
  mercado: string;
  saldo: number;
  vencimiento_pendiente: string | null;
  dias_atraso: number | null;
  bucket: Bucket;
}

interface CuentaCliente {
  cliente_id: number;
  cliente_nombre: string;
  categoria: string | null;
  saldo: number;
  vencimiento_pendiente: string | null;
  dias_atraso: number | null;
  bucket: Bucket;
}

interface MargenProducto {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_vendida: number;
  ingreso: number;
  costo_vendido: number;
  importe_merma: number;
  margen: number;
  margen_pct: number | null;
}

interface MargenRespuesta {
  desde: string;
  hasta: string;
  productos: MargenProducto[];
}

interface ProyeccionDia {
  fecha: string;
  cobros_esperados: number;
  pagos_esperados: number;
  saldo_dia: number;
  saldo_acumulado: number;
}

interface Proyeccion {
  desde: string;
  hasta: string;
  dias: ProyeccionDia[];
  total_cobros_esperados: number;
  total_pagos_esperados: number;
  saldo_proyectado: number;
}

interface ResumenCentral {
  sucursales_sin_cerrar: string[];
}

// V1 · tarjeta "Precio especial" (GET /api/reportes/precio-especial).
interface PrecioEspecialQuien {
  usuario_id: number;
  usuario_nombre: string;
  cantidad: number;
}

interface PrecioEspecialRenglon {
  renglon_id: number;
  producto_nombre: string;
  cantidad: number;
  precio_lista: number | null;
  precio_unitario: number;
  costo_unitario: number | null;
  motivo_precio: string | null;
  motivo_texto: string | null;
  usuario_nombre: string;
  fecha: string;
  fecha_hora: string;
}

interface PrecioEspecial {
  desde: string;
  hasta: string;
  rescatado_merma: number;
  resignado_volumen: number;
  bajo_costo_total: number;
  bajo_costo_cantidad: number;
  bajo_costo_quienes: PrecioEspecialQuien[];
  ultimos: PrecioEspecialRenglon[];
}

const ETIQUETA_MOTIVO: Record<string, string> = {
  se_pasa: 'Se está por pasar',
  volumen_mayorista: 'Volumen mayorista',
  otro: 'Otro',
};

interface TransferenciaPendiente {
  id: number;
  destino_nombre: string;
  pedido_numero: string | null;
  fecha_carga: string | null;
}

interface CompraPorValidar {
  id: number;
  proveedor_nombre: string;
  fecha: string;
  mercado: string;
}

const ETIQUETA_BUCKET: Record<string, string> = {
  al_dia: 'Al día',
  '0-30': '0–30 días',
  '30-60': '30–60 días',
  '+60': '+60 días',
};

function colorBucket(bucket: Bucket): { fondo: string; letra: string } {
  if (bucket === '30-60') return { fondo: 'var(--aviso-bg)', letra: 'var(--aviso)' };
  if (bucket === '+60') return { fondo: 'var(--critico-bg)', letra: 'var(--critico)' };
  return { fondo: 'var(--ok-bg)', letra: 'var(--ok)' };
}

// Columnas `date` (YYYY-MM-DD, sin hora): se parsean a mano para no arrastrar
// corrimientos de huso horario de `new Date('YYYY-MM-DD')` — mismo criterio
// que Caja.tsx (S9).
function formatoFechaCorta(fecha: string): string {
  const [anio, mes, dia] = fecha.slice(0, 10).split('-');
  return `${dia}/${mes}/${anio}`;
}

// S11 · Tablero "General" del Dueño/Admin: deuda a proveedores y a clientes
// (reusa GET /api/cuentas-corrientes/*, de S9), margen real por producto y
// proyección de caja a 30 días (los dos nuevos de esta sesión, GET
// /api/reportes/*) y las cuatro alertas del paquete, armadas acá combinando
// endpoints que ya existen — ver docs/reportes.md para el SQL exacto de cada
// número.
export default function TableroGeneral() {
  const [cuentasProveedores, setCuentasProveedores] = useState<CuentaProveedor[]>([]);
  const [cuentasClientes, setCuentasClientes] = useState<CuentaCliente[]>([]);
  const [cargandoCuentas, setCargandoCuentas] = useState(true);
  const [errorCuentas, setErrorCuentas] = useState('');

  const [margen, setMargen] = useState<MargenRespuesta | null>(null);
  const [cargandoMargen, setCargandoMargen] = useState(true);
  const [errorMargen, setErrorMargen] = useState('');

  const [proyeccion, setProyeccion] = useState<Proyeccion | null>(null);
  const [cargandoProyeccion, setCargandoProyeccion] = useState(true);
  const [errorProyeccion, setErrorProyeccion] = useState('');

  // V1: tarjeta "Precio especial" (renglones de mayorista con precio libre).
  const [precioEspecial, setPrecioEspecial] = useState<PrecioEspecial | null>(null);
  const [cargandoPrecioEspecial, setCargandoPrecioEspecial] = useState(true);
  const [errorPrecioEspecial, setErrorPrecioEspecial] = useState('');

  const [resumenCentral, setResumenCentral] = useState<ResumenCentral | null>(null);
  const [transferenciasPendientes, setTransferenciasPendientes] = useState<TransferenciaPendiente[]>([]);
  const [comprasPorValidar, setComprasPorValidar] = useState<CompraPorValidar[]>([]);
  const [cargandoAlertas, setCargandoAlertas] = useState(true);

  // F3 [#27]: umbral de antigüedad (días) configurable desde Tablero →
  // Configuración; default 7 si todavía no se cargó o si Configuración no
  // llegó a tener esa clave (bases previas a F3).
  const [umbralDiasAntiguedad, setUmbralDiasAntiguedad] = useState(7);

  useEffect(() => {
    Promise.all([
      apiFetch<CuentaProveedor[]>('/api/cuentas-corrientes/proveedores'),
      apiFetch<CuentaCliente[]>('/api/cuentas-corrientes/clientes'),
    ])
      .then(([proveedores, clientes]) => {
        setCuentasProveedores(proveedores);
        setCuentasClientes(clientes);
      })
      .catch((err) => setErrorCuentas(err instanceof ApiError ? err.message : 'No se pudieron cargar las cuentas corrientes'))
      .finally(() => setCargandoCuentas(false));

    apiFetch<MargenRespuesta>('/api/reportes/margen-productos')
      .then(setMargen)
      .catch((err) => setErrorMargen(err instanceof ApiError ? err.message : 'No se pudo calcular el margen por producto'))
      .finally(() => setCargandoMargen(false));

    apiFetch<Proyeccion>('/api/reportes/proyeccion-caja')
      .then(setProyeccion)
      .catch((err) => setErrorProyeccion(err instanceof ApiError ? err.message : 'No se pudo armar la proyección de caja'))
      .finally(() => setCargandoProyeccion(false));

    apiFetch<PrecioEspecial>('/api/reportes/precio-especial')
      .then(setPrecioEspecial)
      .catch((err) => setErrorPrecioEspecial(err instanceof ApiError ? err.message : 'No se pudo cargar el reporte de precio especial'))
      .finally(() => setCargandoPrecioEspecial(false));

    Promise.all([
      apiFetch<ResumenCentral>('/api/cierres-caja/resumen-central'),
      apiFetch<TransferenciaPendiente[]>('/api/transferencias?estado=en_transito'),
      apiFetch<CompraPorValidar[]>('/api/compras/por-validar'),
    ])
      .then(([central, transferencias, compras]) => {
        setResumenCentral(central);
        setTransferenciasPendientes(transferencias);
        setComprasPorValidar(compras);
      })
      .catch(() => {
        // Las alertas son un plus informativo: si algo falla acá no tapa el
        // resto del tablero, solo esa sección queda vacía.
      })
      .finally(() => setCargandoAlertas(false));

    apiFetch<Record<string, string>>('/api/configuracion')
      .then((data) => {
        const n = Number(data.umbral_dias_antiguedad);
        if (Number.isFinite(n) && n >= 0) setUmbralDiasAntiguedad(n);
      })
      .catch(() => {
        // Sin la clave (base vieja) o sin permiso: se queda con el default.
      });
  }, []);

  const deudaProveedores = useMemo(
    () => cuentasProveedores.filter((p) => p.saldo > 0).sort((a, b) => {
      if (!a.vencimiento_pendiente) return 1;
      if (!b.vencimiento_pendiente) return -1;
      return a.vencimiento_pendiente < b.vencimiento_pendiente ? -1 : 1;
    }),
    [cuentasProveedores]
  );
  const deudaClientes = useMemo(
    () => cuentasClientes.filter((c) => c.saldo > 0).sort((a, b) => {
      if (!a.vencimiento_pendiente) return 1;
      if (!b.vencimiento_pendiente) return -1;
      return a.vencimiento_pendiente < b.vencimiento_pendiente ? -1 : 1;
    }),
    [cuentasClientes]
  );
  const cobrosVencidos = useMemo(
    () =>
      cuentasClientes
        .filter((c) => c.dias_atraso != null && c.dias_atraso > umbralDiasAntiguedad)
        .sort((a, b) => (b.dias_atraso ?? 0) - (a.dias_atraso ?? 0)),
    [cuentasClientes, umbralDiasAntiguedad]
  );

  const totalDeudaProveedores = deudaProveedores.reduce((acc, p) => acc + p.saldo, 0);
  const totalDeudaClientes = deudaClientes.reduce((acc, c) => acc + c.saldo, 0);

  const { top10, bottom10 } = useMemo(() => {
    const productos = margen?.productos ?? [];
    const ordenDesc = [...productos].sort((a, b) => b.margen - a.margen);
    return { top10: ordenDesc.slice(0, 10), bottom10: ordenDesc.slice(-10).reverse() };
  }, [margen]);

  const diasConMovimiento = useMemo(
    () => (proyeccion?.dias ?? []).filter((d) => d.cobros_esperados > 0 || d.pagos_esperados > 0),
    [proyeccion]
  );

  const alertas = useMemo(() => {
    const lista: { texto: string; critica: boolean }[] = [];
    if (resumenCentral && resumenCentral.sucursales_sin_cerrar.length > 0) {
      lista.push({
        texto: `Caja sin cerrar hoy: ${resumenCentral.sucursales_sin_cerrar.join(', ')}.`,
        critica: true,
      });
    }
    if (transferenciasPendientes.length > 0) {
      const detalle = transferenciasPendientes
        .slice(0, 4)
        .map((t) => `${t.destino_nombre}${t.pedido_numero ? ` (${t.pedido_numero})` : ''}`)
        .join(', ');
      lista.push({
        texto: `${transferenciasPendientes.length} transferencia(s) en camino sin confirmar recepción: ${detalle}${transferenciasPendientes.length > 4 ? '…' : ''}.`,
        critica: false,
      });
    }
    if (comprasPorValidar.length > 0) {
      const masVieja = [...comprasPorValidar].sort((a, b) => (a.fecha < b.fecha ? -1 : 1))[0];
      lista.push({
        texto: `${comprasPorValidar.length} compra(s) esperando validar. La más vieja: ${formatoFechaCorta(masVieja.fecha)} (${masVieja.proveedor_nombre}).`,
        critica: false,
      });
    }
    if (cobrosVencidos.length > 0) {
      const peor = cobrosVencidos[0];
      lista.push({
        texto: `${cobrosVencidos.length} institución(es) con más de ${umbralDiasAntiguedad} día(s) de atraso (peor: ${peor.cliente_nombre}, ${peor.dias_atraso} días).`,
        critica: true,
      });
    }
    return lista;
  }, [resumenCentral, transferenciasPendientes, comprasPorValidar, cobrosVencidos, umbralDiasAntiguedad]);

  function exportarDeudaProveedores() {
    exportarCSV(
      'deuda-proveedores',
      ['Proveedor', 'Mercado', 'Saldo', 'Vencimiento', 'Antigüedad'],
      deudaProveedores.map((p) => [
        p.proveedor_nombre,
        p.mercado,
        p.saldo,
        p.vencimiento_pendiente ? formatoFechaCorta(p.vencimiento_pendiente) : '',
        p.bucket ? ETIQUETA_BUCKET[p.bucket] : '',
      ])
    );
  }

  function exportarDeudaClientes() {
    exportarCSV(
      'deuda-clientes',
      ['Institución', 'Saldo', 'Vencimiento', 'Antigüedad'],
      deudaClientes.map((c) => [
        c.cliente_nombre,
        c.saldo,
        c.vencimiento_pendiente ? formatoFechaCorta(c.vencimiento_pendiente) : '',
        c.bucket ? ETIQUETA_BUCKET[c.bucket] : '',
      ])
    );
  }

  function exportarMargen() {
    const productos = margen?.productos ?? [];
    exportarCSV(
      `margen-productos-${margen?.desde ?? ''}-a-${margen?.hasta ?? ''}`,
      ['Producto', 'Cantidad vendida', 'Ingreso', 'Costo estimado', 'Merma', 'Margen', 'Margen %'],
      productos.map((p) => [
        p.producto_nombre,
        p.cantidad_vendida,
        p.ingreso,
        p.costo_vendido,
        p.importe_merma,
        p.margen,
        p.margen_pct != null ? p.margen_pct.toFixed(1) : '',
      ])
    );
  }

  function exportarProyeccion() {
    exportarCSV(
      'proyeccion-caja-30-dias',
      ['Fecha', 'Cobros esperados', 'Pagos esperados', 'Saldo del día', 'Saldo acumulado'],
      diasConMovimiento.map((d) => [
        formatoFechaCorta(d.fecha),
        d.cobros_esperados,
        d.pagos_esperados,
        d.saldo_dia,
        d.saldo_acumulado,
      ])
    );
  }

  function exportarPrecioEspecial() {
    const ultimos = precioEspecial?.ultimos ?? [];
    exportarCSV(
      `precio-especial-${precioEspecial?.desde ?? ''}-a-${precioEspecial?.hasta ?? ''}`,
      ['Producto', 'Cantidad', 'Precio de lista', 'Precio aplicado', 'Costo', 'Motivo', 'Vendedor', 'Fecha'],
      ultimos.map((r) => [
        r.producto_nombre,
        r.cantidad,
        r.precio_lista ?? '',
        r.precio_unitario,
        r.costo_unitario ?? '',
        r.motivo_precio ? ETIQUETA_MOTIVO[r.motivo_precio] ?? r.motivo_precio : '',
        r.usuario_nombre,
        formatoFechaCorta(r.fecha),
      ])
    );
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>General</h1>
      </div>

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--rojo)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Alertas</h2>
        {cargandoAlertas && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
        {!cargandoAlertas && (
          <div className="alertas-lista">
            {alertas.map((a, i) => (
              <div key={i} className={`alerta-item${a.critica ? '' : ' alerta-item--ok'}`} style={!a.critica ? { background: 'var(--aviso-bg)', color: 'var(--aviso)' } : undefined}>
                {a.texto}
              </div>
            ))}
            {alertas.length === 0 && <div className="alerta-item alerta-item--ok">Todo al día: sin cajas sin cerrar, transferencias sin confirmar, compras sin validar ni cobros vencidos.</div>}
          </div>
        )}
      </div>

      <div className="stat-grid">
        <div className="stat-card stat-card--critico">
          <span className="stat-card__etiqueta">Deuda a proveedores</span>
          <span className="stat-card__valor">{formatearPesos(totalDeudaProveedores)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__etiqueta">Deuda de clientes (a cobrar)</span>
          <span className="stat-card__valor">{formatearPesos(totalDeudaClientes)}</span>
        </div>
        {proyeccion && (
          <div className={`stat-card${proyeccion.saldo_proyectado < 0 ? ' stat-card--critico' : ''}`}>
            <span className="stat-card__etiqueta">Proyección de caja a 30 días</span>
            <span className="stat-card__valor">{formatearPesos(proyeccion.saldo_proyectado)}</span>
          </div>
        )}
      </div>

      {errorCuentas && <p className="texto-error">{errorCuentas}</p>}
      {!errorCuentas && (
        <>
          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>Deuda a proveedores, con vencimientos</h2>
              <button type="button" className="btn btn-secundario" onClick={exportarDeudaProveedores}>
                Exportar a Excel
              </button>
            </div>
            {cargandoCuentas && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {!cargandoCuentas && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Proveedor</th>
                      <th>Mercado</th>
                      <th>Saldo</th>
                      <th>Vencimiento</th>
                      <th>Antigüedad</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deudaProveedores.map((p) => {
                      const colores = colorBucket(p.bucket);
                      return (
                        <tr key={p.proveedor_id}>
                          <td>{p.proveedor_nombre}</td>
                          <td>{p.mercado}</td>
                          <td className="celda-precio">{formatearPesos(p.saldo)}</td>
                          <td>{p.vencimiento_pendiente ? formatoFechaCorta(p.vencimiento_pendiente) : '—'}</td>
                          <td>
                            {p.bucket && (
                              <span className="badge-estado" style={{ background: colores.fondo, color: colores.letra }}>
                                {ETIQUETA_BUCKET[p.bucket]}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {deudaProveedores.length === 0 && (
                      <tr>
                        <td colSpan={5}>No hay deuda pendiente con proveedores.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>Deuda de clientes, con antigüedad</h2>
              <button type="button" className="btn btn-secundario" onClick={exportarDeudaClientes}>
                Exportar a Excel
              </button>
            </div>
            {cargandoCuentas && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {!cargandoCuentas && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Institución</th>
                      <th>Saldo</th>
                      <th>Vencimiento</th>
                      <th>Antigüedad</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deudaClientes.map((c) => {
                      const colores = colorBucket(c.bucket);
                      return (
                        <tr key={c.cliente_id}>
                          <td>{c.cliente_nombre}</td>
                          <td className="celda-precio">{formatearPesos(c.saldo)}</td>
                          <td>{c.vencimiento_pendiente ? formatoFechaCorta(c.vencimiento_pendiente) : '—'}</td>
                          <td>
                            {c.bucket && (
                              <span className="badge-estado" style={{ background: colores.fondo, color: colores.letra }}>
                                {ETIQUETA_BUCKET[c.bucket]}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {deudaClientes.length === 0 && (
                      <tr>
                        <td colSpan={4}>No hay instituciones con deuda pendiente.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {errorMargen && <p className="texto-error">{errorMargen}</p>}
      {!errorMargen && (
        <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
          <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            {/* F4 [#45]: "Margen real (con merma)", para no confundirlo con el
                "Margen bruto (sin merma)" del panel 6 de /tv (C2) — acá sí se
                resta la merma confirmada del período, allá no. */}
            <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>
              Margen real (con merma) por producto{' '}
              {margen ? `(${formatoFechaCorta(margen.desde)} a ${formatoFechaCorta(margen.hasta)})` : ''}
            </h2>
            <button type="button" className="btn btn-secundario" onClick={exportarMargen}>
              Exportar a Excel
            </button>
          </div>
          {cargandoMargen && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
          {!cargandoMargen && (
            <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 420px', minWidth: 0 }}>
                <h3 style={{ color: 'var(--dtinta)' }}>Top 10 — mejor margen</h3>
                <div className="tabla-scroll">
                  <table className="tabla-numeros tabla-numeros--compacta">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Ingreso</th>
                        <th>Margen</th>
                        <th>%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {top10.map((p) => (
                        <tr key={p.producto_id}>
                          <td>{p.producto_nombre}</td>
                          <td className="celda-precio">{formatearPesos(p.ingreso)}</td>
                          <td className="celda-precio" style={{ color: 'var(--ok)' }}>
                            {formatearPesos(p.margen)}
                          </td>
                          <td>{p.margen_pct != null ? `${formatoNumero(p.margen_pct)}%` : '—'}</td>
                        </tr>
                      ))}
                      {top10.length === 0 && (
                        <tr>
                          <td colSpan={4}>Sin movimiento en el período.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              <div style={{ flex: '1 1 420px', minWidth: 0 }}>
                <h3 style={{ color: 'var(--dtinta)' }}>Bottom 10 — peor margen</h3>
                <div className="tabla-scroll">
                  <table className="tabla-numeros tabla-numeros--compacta">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Ingreso</th>
                        <th>Margen</th>
                        <th>%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bottom10.map((p) => (
                        <tr key={p.producto_id}>
                          <td>{p.producto_nombre}</td>
                          <td className="celda-precio">{formatearPesos(p.ingreso)}</td>
                          <td className="celda-precio" style={{ color: p.margen < 0 ? 'var(--critico)' : 'var(--dtinta)' }}>
                            {formatearPesos(p.margen)}
                          </td>
                          <td>{p.margen_pct != null ? `${formatoNumero(p.margen_pct)}%` : '—'}</td>
                        </tr>
                      ))}
                      {bottom10.length === 0 && (
                        <tr>
                          <td colSpan={4}>Sin movimiento en el período.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {errorProyeccion && <p className="texto-error">{errorProyeccion}</p>}
      {!errorProyeccion && (
        <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
          <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>Proyección de caja a 30 días</h2>
            <button type="button" className="btn btn-secundario" onClick={exportarProyeccion}>
              Exportar a Excel
            </button>
          </div>
          {cargandoProyeccion && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
          {!cargandoProyeccion && proyeccion && (
            <>
              <p style={{ color: 'var(--dtinta2)' }}>
                Solo cuentas corrientes ya cargadas (deuda con vencimiento conocido): cobros esperados{' '}
                {formatearPesos(proyeccion.total_cobros_esperados)} − pagos esperados{' '}
                {formatearPesos(proyeccion.total_pagos_esperados)} = saldo proyectado{' '}
                <strong style={{ color: proyeccion.saldo_proyectado < 0 ? 'var(--critico)' : 'var(--ok)' }}>
                  {formatearPesos(proyeccion.saldo_proyectado)}
                </strong>
                . No incluye ventas ni compras futuras, ni gastos recurrentes.
              </p>
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Cobros esperados</th>
                      <th>Pagos esperados</th>
                      <th>Saldo del día</th>
                      <th>Saldo acumulado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diasConMovimiento.map((d) => (
                      <tr key={d.fecha}>
                        <td>{formatoFechaCorta(d.fecha)}</td>
                        <td className="celda-precio">{formatearPesos(d.cobros_esperados)}</td>
                        <td className="celda-precio">{formatearPesos(d.pagos_esperados)}</td>
                        <td className="celda-precio" style={{ color: d.saldo_dia < 0 ? 'var(--critico)' : 'var(--ok)' }}>
                          {formatearPesos(d.saldo_dia)}
                        </td>
                        <td className="celda-precio" style={{ color: d.saldo_acumulado < 0 ? 'var(--critico)' : 'var(--dtinta)' }}>
                          {formatearPesos(d.saldo_acumulado)}
                        </td>
                      </tr>
                    ))}
                    {diasConMovimiento.length === 0 && (
                      <tr>
                        <td colSpan={5}>No hay cobros ni pagos con vencimiento en los próximos 30 días.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {errorPrecioEspecial && <p className="texto-error">{errorPrecioEspecial}</p>}
      {/* F7 · Punto 1: el mayorista ya no es un rol con color propio — el
          borde de este panel pasa al color de Vendedora, que es quien ahora
          tiene el permiso `puede_vender_mayorista`. */}
      {!errorPrecioEspecial && (
        <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--rol-vendedora)' }}>
          <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            {/* V1: precio libre del Vendedor Mayorista — merma rescatada,
                volumen resignado y ventas bajo costo, con quién las hizo. */}
            <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>
              Precio especial{' '}
              {precioEspecial ? `(${formatoFechaCorta(precioEspecial.desde)} a ${formatoFechaCorta(precioEspecial.hasta)})` : ''}
            </h2>
            <button type="button" className="btn btn-secundario" onClick={exportarPrecioEspecial}>
              Exportar a Excel
            </button>
          </div>
          {cargandoPrecioEspecial && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
          {!cargandoPrecioEspecial && precioEspecial && (
            <>
              <div className="stat-grid">
                <div className="stat-card">
                  <span className="stat-card__etiqueta">Rescatado de la merma</span>
                  <span className="stat-card__valor" style={{ color: 'var(--ok)' }}>
                    {formatearPesos(precioEspecial.rescatado_merma)}
                  </span>
                  <span style={{ color: 'var(--dtinta2)', fontSize: 13 }}>esto se iba a tirar</span>
                </div>
                <div className="stat-card">
                  <span className="stat-card__etiqueta">Resignado por volumen</span>
                  <span className="stat-card__valor">{formatearPesos(precioEspecial.resignado_volumen)}</span>
                </div>
                <div className="stat-card">
                  <span className="stat-card__etiqueta">Vendido bajo costo</span>
                  <span className="stat-card__valor" style={{ color: precioEspecial.bajo_costo_total > 0 ? 'var(--critico)' : 'var(--dtinta)' }}>
                    {formatearPesos(precioEspecial.bajo_costo_total)}
                  </span>
                  <span style={{ color: 'var(--dtinta2)', fontSize: 13 }}>
                    {precioEspecial.bajo_costo_cantidad} renglón(es)
                    {precioEspecial.bajo_costo_quienes.length > 0
                      ? ` — ${precioEspecial.bajo_costo_quienes.map((q) => `${q.usuario_nombre} (${q.cantidad})`).join(', ')}`
                      : ''}
                  </span>
                </div>
              </div>
              <div className="tabla-scroll" style={{ marginTop: 16 }}>
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th>Cantidad</th>
                      <th>Precio de lista</th>
                      <th>Precio aplicado</th>
                      <th>Costo</th>
                      <th>Motivo</th>
                      <th>Vendedor</th>
                      <th>Fecha</th>
                    </tr>
                  </thead>
                  <tbody>
                    {precioEspecial.ultimos.map((r) => {
                      const bajoCosto = r.costo_unitario != null && r.precio_unitario < r.costo_unitario;
                      return (
                        <tr key={r.renglon_id}>
                          <td>{r.producto_nombre}</td>
                          <td>{formatoNumero(r.cantidad)}</td>
                          <td className="celda-precio">{r.precio_lista != null ? formatearPesos(r.precio_lista) : '—'}</td>
                          <td className="celda-precio" style={{ color: bajoCosto ? 'var(--critico)' : 'var(--dtinta)' }}>
                            {formatearPesos(r.precio_unitario)}
                          </td>
                          <td className="celda-precio">{r.costo_unitario != null ? formatearPesos(r.costo_unitario) : '—'}</td>
                          <td>{r.motivo_precio ? ETIQUETA_MOTIVO[r.motivo_precio] ?? r.motivo_precio : '—'}</td>
                          <td>{r.usuario_nombre}</td>
                          <td>{formatoFechaCorta(r.fecha)}</td>
                        </tr>
                      );
                    })}
                    {precioEspecial.ultimos.length === 0 && (
                      <tr>
                        <td colSpan={8}>Sin renglones con precio especial en el período.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
