import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha, formatoNumero } from '../../utilidades/formato';
import { productosParaBuscador } from '../../utilidades/productos';
import { Selector } from '../../componentes/Selector';

interface Producto {
  id: number;
  nombre: string;
  unidad_compra: string;
  unidad_venta: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface Sucursal {
  id: number;
  nombre: string;
  es_central: boolean;
  activa: boolean;
  tipo: string;
}

interface Usuario {
  id: number;
  nombre: string;
  rol: string;
  activo: boolean;
}

interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  unidad_compra: string;
  cantidad_bultos: string | null;
  cantidad_enviada: string;
  cantidad_recibida: string | null;
  diferencia: string | null;
}

interface Transferencia {
  id: number;
  pedido_numero: string | null;
  origen_nombre: string;
  destino_nombre: string;
  repartidor_nombre: string;
  estado: 'cargada' | 'en_transito' | 'recibida';
  creado_en: string;
  fecha_carga: string | null;
  fecha_recepcion: string | null;
  renglones: Renglon[];
}

const ETIQUETA_ESTADO: Record<string, string> = {
  cargada: 'Por cargar',
  en_transito: 'En camino',
  recibida: 'Entregada',
};

// Se carga una de las dos por renglón (bultos o kg), nunca las dos — igual
// criterio que "Preparar" en PedidosSucursal.tsx.
interface RenglonNueva {
  producto_id: number;
  producto_nombre: string;
  modo: 'bultos' | 'kg';
  valor: string;
}

export default function Transferencias() {
  const [transferencias, setTransferencias] = useState<Transferencia[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [seleccionada, setSeleccionada] = useState<Transferencia | null>(null);

  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [repartidores, setRepartidores] = useState<Usuario[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);

  const [destinoId, setDestinoId] = useState<number | null>(null);
  const [repartidorId, setRepartidorId] = useState<number | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [productoIdEnCurso, setProductoIdEnCurso] = useState<number | null>(null);
  const [modo, setModo] = useState<'bultos' | 'kg'>('bultos');
  const [valor, setValor] = useState('');
  const [renglones, setRenglones] = useState<RenglonNueva[]>([]);
  const [guardando, setGuardando] = useState(false);
  const [errorNueva, setErrorNueva] = useState('');
  const [avisoNueva, setAvisoNueva] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Transferencia[]>('/api/transferencias');
      setTransferencias(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las transferencias');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
    apiFetch<Sucursal[]>('/api/sucursales')
      .then((data) => setSucursales(data.filter((s) => !s.es_central && s.activa)))
      .catch(() => setSucursales([]));
    apiFetch<Usuario[]>('/api/usuarios')
      .then((data) => setRepartidores(data.filter((u) => u.rol === 'repartidor' && u.activo)))
      .catch(() => setRepartidores([]));
    apiFetch<Producto[]>('/api/productos')
      .then((data) => setProductos(data.filter((p) => p.activo)))
      .catch(() => setProductos([]));
  }, []);

  const productosFiltrados = useMemo(() => productosParaBuscador(productos, busqueda), [productos, busqueda]);
  const productoEnCurso = productos.find((p) => p.id === productoIdEnCurso) ?? null;

  function agregarRenglon() {
    setErrorNueva('');
    if (!productoIdEnCurso || !productoEnCurso) {
      setErrorNueva('Elegí un producto');
      return;
    }
    const valorNum = Number(valor);
    if (!valor || !(valorNum > 0)) {
      setErrorNueva('La cantidad tiene que ser mayor a cero');
      return;
    }
    setRenglones((actual) => [
      ...actual,
      { producto_id: productoEnCurso.id, producto_nombre: productoEnCurso.nombre, modo, valor },
    ]);
    setProductoIdEnCurso(null);
    setValor('');
    setBusqueda('');
  }

  function quitarRenglon(indice: number) {
    setRenglones((actual) => actual.filter((_, i) => i !== indice));
  }

  async function crearTransferencia() {
    setErrorNueva('');
    setAvisoNueva('');
    if (!destinoId) {
      setErrorNueva('Elegí la sucursal de destino');
      return;
    }
    if (!repartidorId) {
      setErrorNueva('Elegí el repartidor');
      return;
    }
    if (renglones.length === 0) {
      setErrorNueva('Agregá al menos un renglón');
      return;
    }

    setGuardando(true);
    try {
      await apiFetch('/api/transferencias', {
        method: 'POST',
        body: JSON.stringify({
          destino_id: destinoId,
          repartidor_id: repartidorId,
          renglones: renglones.map((r) => ({
            producto_id: r.producto_id,
            ...(r.modo === 'bultos' ? { cantidad_bultos: Number(r.valor) } : { cantidad_kg: Number(r.valor) }),
          })),
        }),
      });
      setAvisoNueva('Transferencia creada');
      setDestinoId(null);
      setRepartidorId(null);
      setRenglones([]);
      await cargar();
    } catch (err) {
      setErrorNueva(err instanceof ApiError ? err.message : 'No se pudo crear la transferencia');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Nueva transferencia</h1>
      </div>

      <div className="form-panel">
        <label>
          Destino
          <Selector
            value={destinoId ?? ''}
            onChange={(e) => setDestinoId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Elegí la sucursal…</option>
            {sucursales.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nombre}
              </option>
            ))}
          </Selector>
        </label>
        <label>
          Repartidor
          <Selector
            value={repartidorId ?? ''}
            onChange={(e) => setRepartidorId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Elegí un repartidor…</option>
            {repartidores.map((r) => (
              <option key={r.id} value={r.id}>
                {r.nombre}
              </option>
            ))}
          </Selector>
        </label>
      </div>

      <input
        className="compra__buscador"
        type="text"
        placeholder="Buscar producto…"
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
      />
      <div className="compra__productos">
        {productosFiltrados.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`compra__producto-btn${productoIdEnCurso === p.id ? ' compra__producto-btn--activo' : ''}`}
            onClick={() => setProductoIdEnCurso(p.id)}
          >
            {p.nombre}
          </button>
        ))}
        {productosFiltrados.length === 0 && <p className="compra__sin-datos">No hay productos que coincidan.</p>}
      </div>

      <div className="compra__renglon-form">
        <label>
          Modo
          <Selector value={modo} onChange={(e) => setModo(e.target.value as 'bultos' | 'kg')}>
            <option value="bultos">Bultos{productoEnCurso ? ` (${productoEnCurso.unidad_compra})` : ''}</option>
            <option value="kg">Kg{productoEnCurso ? ` (${productoEnCurso.unidad_venta})` : ''}</option>
          </Selector>
        </label>
        <label>
          Cantidad
          <input
            type="number"
            min="0.01"
            step="0.01"
            inputMode="decimal"
            value={valor}
            onChange={(e) => setValor(e.target.value)}
          />
        </label>
        <button type="button" className="btn btn-principal btn-xl" onClick={agregarRenglon}>
          Agregar renglón
        </button>
      </div>

      {renglones.length > 0 && (
        <table className="tabla-renglones">
          <thead>
            <tr>
              <th>Producto</th>
              <th>Cantidad</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {renglones.map((r, i) => (
              <tr key={i}>
                <td>{r.producto_nombre}</td>
                <td>
                  {r.valor} {r.modo === 'bultos' ? 'bultos' : 'kg'}
                </td>
                <td>
                  <button
                    type="button"
                    className="compra__quitar-renglon"
                    onClick={() => quitarRenglon(i)}
                    aria-label="Quitar renglón"
                  >
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {errorNueva && <p className="texto-error">{errorNueva}</p>}
      {avisoNueva && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoNueva}</p>}
      <button
        type="button"
        className="btn btn-principal btn-xl"
        style={{ marginTop: 10 }}
        onClick={crearTransferencia}
        disabled={guardando}
      >
        {guardando ? 'Creando…' : 'Crear transferencia'}
      </button>

      <div className="seccion__cabecera" style={{ marginTop: 32 }}>
        <h1>Todas las transferencias</h1>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="compras-lista">
            {transferencias.length === 0 && (
              <p className="compra__sin-datos">Todavía no hay transferencias.</p>
            )}
            {transferencias.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`compras-lista__item${seleccionada?.id === t.id ? ' compras-lista__item--activo' : ''}`}
                onClick={() => setSeleccionada(t)}
              >
                <span className="compras-lista__info">
                  <strong>{t.destino_nombre}</strong>
                  <span>
                    {t.pedido_numero ?? 'Transferencia directa'} · {formatoFecha(t.creado_en)} · repartidor:{' '}
                    {t.repartidor_nombre}
                  </span>
                </span>
                <span className={`badge-estado badge-estado--${t.estado}`}>
                  {ETIQUETA_ESTADO[t.estado] ?? t.estado}
                </span>
              </button>
            ))}
          </div>

          {seleccionada && (
            <div className="compras-detalle">
              <div className="compras-detalle__renglones">
                <h2>
                  {seleccionada.origen_nombre} → {seleccionada.destino_nombre}{' '}
                  <small>({seleccionada.pedido_numero ?? 'sin pedido'})</small>
                </h2>
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Enviado</th>
                        <th>Recibido</th>
                        <th>Diferencia</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seleccionada.renglones.map((r) => {
                        const diferencia = r.diferencia != null ? Number(r.diferencia) : null;
                        return (
                          <tr key={r.id}>
                            <td>{r.producto_nombre}</td>
                            <td>
                              {formatoNumero(r.cantidad_enviada)} {r.unidad_venta}
                              {r.cantidad_bultos != null && (
                                <>
                                  <br />
                                  <small>{formatoNumero(r.cantidad_bultos)} bultos</small>
                                </>
                              )}
                            </td>
                            <td>
                              {r.cantidad_recibida != null
                                ? `${formatoNumero(r.cantidad_recibida)} ${r.unidad_venta}`
                                : '—'}
                            </td>
                            <td className={diferencia && diferencia !== 0 ? 'diferencia-aviso' : undefined}>
                              {diferencia != null
                                ? `${diferencia > 0 ? '+' : ''}${formatoNumero(diferencia)} ${r.unidad_venta}`
                                : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <button
                  type="button"
                  className="btn btn-secundario"
                  style={{ marginTop: 12 }}
                  onClick={() => setSeleccionada(null)}
                >
                  Cerrar
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
