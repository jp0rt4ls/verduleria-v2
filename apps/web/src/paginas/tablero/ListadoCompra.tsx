import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha, formatearPesos } from '../../utilidades/formato';
import { Selector } from '../../componentes/Selector';

interface FilaListado {
  compra_id: number;
  fecha: string;
  mercado: string;
  proveedor_nombre: string;
  producto_id: number;
  producto_nombre: string;
  cantidad: string;
  unidad_compra: string;
  costo_unitario: string | null;
  precio_al_validar: string;
  precio_vigente_hoy: string;
  oferta: string | null;
}

const ETIQUETA_MERCADO: Record<string, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

// R2/F3: "vista Listado de compra" del Dueño — de cada renglón de una compra
// ya validada, de dónde salió, cuánto costó por kg (el precio_unitario que
// quedó en su movimiento de ingreso, con el flete ya prorrateado) y "Precio
// que sale" = el precio de venta que se fijó AL VALIDAR esa compra (F3 [#3],
// reconstruido de precios_historial en la API) — no el de hoy. Si el vigente
// hoy es distinto, se muestra al lado, más chico.
export default function ListadoCompra() {
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [mercado, setMercado] = useState('');

  const [filas, setFilas] = useState<FilaListado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function cargar() {
      setCargando(true);
      setError('');
      const params = new URLSearchParams();
      if (desde) params.set('desde', desde);
      if (hasta) params.set('hasta', hasta);
      if (mercado) params.set('mercado', mercado);
      try {
        const data = await apiFetch<FilaListado[]>(`/api/compras/listado?${params.toString()}`);
        setFilas(data);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'No se pudo cargar el listado de compra');
      } finally {
        setCargando(false);
      }
    }
    cargar();
  }, [desde, hasta, mercado]);

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Listado de compra</h1>
      </div>

      <div className="filtros-tablero">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dtinta)' }}>
          Desde
          <input
            className="input-oscuro"
            type="date"
            value={desde}
            onChange={(e) => setDesde(e.target.value)}
          />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dtinta)' }}>
          Hasta
          <input
            className="input-oscuro"
            type="date"
            value={hasta}
            onChange={(e) => setHasta(e.target.value)}
          />
        </label>
        <Selector value={mercado} onChange={(e) => setMercado(e.target.value)}>
          <option value="">Todos los mercados</option>
          <option value="norte">Norte</option>
          <option value="sur">Sur</option>
          <option value="central">Mercado Central</option>
        </Selector>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <div className="tabla-scroll">
          <table className="tabla-numeros">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>De dónde se compró</th>
                <th>Producto</th>
                <th>Cantidad</th>
                <th>Unidad</th>
                <th>Costo por kg</th>
                <th>Precio que sale</th>
                <th>Promo</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => (
                <tr key={`${f.compra_id}-${f.producto_id}`}>
                  <td>{formatoFecha(f.fecha)}</td>
                  <td>
                    {f.proveedor_nombre}
                    <br />
                    <small>{ETIQUETA_MERCADO[f.mercado] ?? f.mercado}</small>
                  </td>
                  <td>{f.producto_nombre}</td>
                  <td>{f.cantidad}</td>
                  <td>{f.unidad_compra}</td>
                  <td className="celda-precio">
                    {f.costo_unitario != null ? formatearPesos(f.costo_unitario) : '—'}
                  </td>
                  <td className="celda-precio">
                    {formatearPesos(f.precio_al_validar)}
                    {Number(f.precio_vigente_hoy) !== Number(f.precio_al_validar) && (
                      <>
                        <br />
                        <small style={{ color: 'var(--dtinta2)' }}>
                          hoy: {formatearPesos(f.precio_vigente_hoy)}
                        </small>
                      </>
                    )}
                  </td>
                  <td>{f.oferta ?? '—'}</td>
                </tr>
              ))}
              {filas.length === 0 && (
                <tr>
                  <td colSpan={8}>No hay compras validadas que coincidan con el filtro.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
