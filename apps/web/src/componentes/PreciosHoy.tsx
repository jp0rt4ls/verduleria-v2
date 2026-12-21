import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api/cliente';
import { formatearPesos } from '../utilidades/formato';
import { CantidadStock } from './CantidadStock';

// "Precios de hoy" (R4) — sección de solo lectura en /mostrador: la
// Vendedora ve producto, cantidad en stock de su sucursal, unidad,
// observación (la oferta, p. ej. "3*3000") y los precios de venta, con
// buscador. Nunca el costo: por eso este componente no pide precio_costo
// ni lo muestra en ningún lado. Combina dos endpoints que ya existían
// (GET /api/stock, sin sucursal_id — la propia sale del JWT — y GET
// /api/productos) en vez de sumar un endpoint nuevo para esto solo.

interface FilaStock {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
}

interface Producto {
  id: number;
  nombre: string;
  precio_minorista: string;
  precio_medio_bulto: string | null;
  precio_bulto: string | null;
  precio_deposito: string | null;
  oferta: string | null;
  activo: boolean;
}

interface FilaPrecio extends FilaStock {
  oferta: string | null;
  precio_minorista: string;
  precio_medio_bulto: string | null;
  precio_bulto: string | null;
  precio_deposito: string | null;
}

export function PreciosHoy() {
  const [stock, setStock] = useState<FilaStock[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);
  const [cargando, setCargando] = useState(true);
  const [busqueda, setBusqueda] = useState('');

  useEffect(() => {
    async function cargar() {
      setCargando(true);
      try {
        const [stockData, productosData] = await Promise.all([
          apiFetch<FilaStock[]>('/api/stock'),
          apiFetch<Producto[]>('/api/productos'),
        ]);
        setStock(stockData);
        setProductos(productosData);
      } catch {
        setStock([]);
        setProductos([]);
      } finally {
        setCargando(false);
      }
    }
    cargar();
  }, []);

  const filas = useMemo<FilaPrecio[]>(() => {
    const porId = new Map(productos.map((p) => [p.id, p]));
    return stock
      .filter((s) => porId.get(s.producto_id)?.activo)
      .map((s) => {
        const p = porId.get(s.producto_id);
        return {
          ...s,
          oferta: p?.oferta ?? null,
          precio_minorista: p?.precio_minorista ?? '0',
          precio_medio_bulto: p?.precio_medio_bulto ?? null,
          precio_bulto: p?.precio_bulto ?? null,
          precio_deposito: p?.precio_deposito ?? null,
        };
      });
  }, [stock, productos]);

  const filtradas = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    if (!texto) return filas;
    return filas.filter((f) => f.producto_nombre.toLowerCase().includes(texto));
  }, [filas, busqueda]);

  return (
    <div className="panel-seccion" style={{ borderLeftColor: 'var(--rol-vendedora)' }}>
      <h2>Precios de hoy</h2>

      {cargando && <p>Cargando…</p>}

      {!cargando && (
        <>
          <input
            className="compra__buscador"
            type="search"
            placeholder="Buscar producto…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
          <div className="tabla-scroll" style={{ maxHeight: 360, overflowY: 'auto' }}>
            <table className="tabla-renglones">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Stock</th>
                  <th>Unidad</th>
                  <th>Observación</th>
                  <th>X Kg</th>
                  <th>½ Bulto</th>
                  <th>Bulto</th>
                  <th>En Dep.</th>
                </tr>
              </thead>
              <tbody>
                {filtradas.map((f) => (
                  <tr key={f.producto_id}>
                    <td>{f.producto_nombre}</td>
                    <td>
                      <CantidadStock cantidad={f.cantidad} />
                    </td>
                    <td>{f.unidad_venta}</td>
                    <td>{f.oferta ?? '—'}</td>
                    <td>{formatearPesos(f.precio_minorista)}</td>
                    <td>{f.precio_medio_bulto != null ? formatearPesos(f.precio_medio_bulto) : '—'}</td>
                    <td>{f.precio_bulto != null ? formatearPesos(f.precio_bulto) : '—'}</td>
                    <td>{f.precio_deposito != null ? formatearPesos(f.precio_deposito) : '—'}</td>
                  </tr>
                ))}
                {filtradas.length === 0 && (
                  <tr>
                    <td colSpan={8}>No hay productos que coincidan con la búsqueda.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
