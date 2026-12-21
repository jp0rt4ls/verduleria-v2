import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { exportarCSV } from '../../utilidades/exportarExcel';
import { formatoNumero, formatearPesos } from '../../utilidades/formato';

interface VentaHoy {
  id: number;
  sucursal_id: number;
  sucursal_nombre: string | null;
  total: string;
  medio_pago: string;
  anulado: boolean;
}

interface MermaProducto {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  importe: string;
}

interface MermaSemana {
  productos: MermaProducto[];
  total: number;
}

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

// S11 · Tablero "Ventas" del Dueño/Admin: caja de hoy por sucursal y
// consolidada (docs/reportes.md § Caja de hoy) y merma de la semana top 5
// (ya calculada por GET /api/merma/semana, de S4 — acá solo se recorta a los
// primeros 5, que ya vienen ordenados por importe desc).
export default function TableroVentas() {
  const [ventasHoy, setVentasHoy] = useState<VentaHoy[]>([]);
  const [cargandoVentas, setCargandoVentas] = useState(true);
  const [errorVentas, setErrorVentas] = useState('');

  const [mermaSemana, setMermaSemana] = useState<MermaSemana | null>(null);
  const [cargandoMerma, setCargandoMerma] = useState(true);
  const [errorMerma, setErrorMerma] = useState('');

  useEffect(() => {
    apiFetch<VentaHoy[]>(`/api/ventas?fecha=${hoyISO()}`)
      .then(setVentasHoy)
      .catch((err) => setErrorVentas(err instanceof ApiError ? err.message : 'No se pudo cargar la caja de hoy'))
      .finally(() => setCargandoVentas(false));

    apiFetch<MermaSemana>('/api/merma/semana')
      .then(setMermaSemana)
      .catch((err) => setErrorMerma(err instanceof ApiError ? err.message : 'No se pudo cargar la merma de la semana'))
      .finally(() => setCargandoMerma(false));
  }, []);

  const porSucursal = useMemo(() => {
    const mapa = new Map<number, { nombre: string; cantidad: number; total: number }>();
    for (const v of ventasHoy) {
      if (v.anulado) continue;
      const actual = mapa.get(v.sucursal_id) ?? { nombre: v.sucursal_nombre ?? '—', cantidad: 0, total: 0 };
      actual.cantidad += 1;
      actual.total += Number(v.total);
      mapa.set(v.sucursal_id, actual);
    }
    return [...mapa.entries()]
      .map(([sucursal_id, d]) => ({ sucursal_id, ...d }))
      .sort((a, b) => b.total - a.total);
  }, [ventasHoy]);

  const totalHoy = porSucursal.reduce((acc, s) => acc + s.total, 0);
  const ventasVigentesHoy = ventasHoy.filter((v) => !v.anulado).length;

  const top5Merma = mermaSemana?.productos.slice(0, 5) ?? [];

  function exportarVentasHoy() {
    exportarCSV(
      `caja-hoy-${hoyISO()}`,
      ['Sucursal', 'Ventas', 'Total'],
      porSucursal.map((s) => [s.nombre, s.cantidad, s.total])
    );
  }

  function exportarMerma() {
    exportarCSV(
      'merma-semana',
      ['Producto', 'Unidad', 'Cantidad', 'Importe'],
      top5Merma.map((p) => [p.producto_nombre, p.unidad_venta, p.cantidad, p.importe])
    );
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Ventas</h1>
      </div>

      {errorVentas && <p className="texto-error">{errorVentas}</p>}
      {!errorVentas && (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <span className="stat-card__etiqueta">Caja de hoy — consolidada</span>
              <span className="stat-card__valor">{formatearPesos(totalHoy)}</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__etiqueta">Ventas de hoy (todas las sucursales)</span>
              <span className="stat-card__valor">{ventasVigentesHoy}</span>
            </div>
          </div>

          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>Caja de hoy por sucursal</h2>
              <button type="button" className="btn btn-secundario" onClick={exportarVentasHoy}>
                Exportar a Excel
              </button>
            </div>
            {cargandoVentas && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {!cargandoVentas && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Sucursal</th>
                      <th>Ventas</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {porSucursal.map((s) => (
                      <tr key={s.sucursal_id}>
                        <td>{s.nombre}</td>
                        <td>{s.cantidad}</td>
                        <td className="celda-precio">{formatearPesos(s.total)}</td>
                      </tr>
                    ))}
                    {porSucursal.length === 0 && (
                      <tr>
                        <td colSpan={3}>Todavía no hay ventas cargadas hoy.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {errorMerma && <p className="texto-error">{errorMerma}</p>}
      {!errorMerma && (
        <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--rojo)' }}>
          <div className="seccion__acciones" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 style={{ color: 'var(--dtinta)', margin: 0 }}>
              Merma de la semana — top 5 {mermaSemana ? `(total: ${formatearPesos(mermaSemana.total)})` : ''}
            </h2>
            <button type="button" className="btn btn-secundario" onClick={exportarMerma}>
              Exportar a Excel
            </button>
          </div>
          {cargandoMerma && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
          {!cargandoMerma && (
            <div className="tabla-scroll">
              <table className="tabla-numeros">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Cantidad</th>
                    <th>Importe</th>
                  </tr>
                </thead>
                <tbody>
                  {top5Merma.map((p) => (
                    <tr key={p.producto_id}>
                      <td>{p.producto_nombre}</td>
                      <td>
                        {formatoNumero(p.cantidad)} {p.unidad_venta}
                      </td>
                      <td className="celda-precio">{formatearPesos(p.importe)}</td>
                    </tr>
                  ))}
                  {top5Merma.length === 0 && (
                    <tr>
                      <td colSpan={3}>Sin merma confirmada en los últimos 7 días.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
