import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { formatoNumero } from '../utilidades/formato';
import { productosParaBuscador } from '../utilidades/productos';

// "Se tira", compartido entre Vendedora (/mostrador) y Encargada (/sucursal):
// dos toques — elegir producto, cargar cantidad y motivo — y "Registrar".
// GET /api/merma ya devuelve, según el rol de quien pregunta, solo lo que
// corresponde mostrar acá (la propia sucursal, y para Vendedora solo hoy),
// así que este componente solo filtra a "hoy" para el título de la lista.

interface Producto {
  id: number;
  nombre: string;
  unidad_venta: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface Merma {
  id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  motivo: string;
  estado: string;
  fecha_hora: string;
}

type Motivo = 'se_paso' | 'vino_mal' | 'se_rompio';

const MOTIVOS: { valor: Motivo; etiqueta: string }[] = [
  { valor: 'se_paso', etiqueta: 'Se pasó' },
  { valor: 'vino_mal', etiqueta: 'Vino mal' },
  { valor: 'se_rompio', etiqueta: 'Se rompió' },
];

const ETIQUETA_MOTIVO: Record<string, string> = {
  se_paso: 'Se pasó',
  vino_mal: 'Vino mal',
  se_rompio: 'Se rompió',
};

const ETIQUETA_ESTADO: Record<string, string> = {
  pendiente: 'Pendiente',
  confirmada: 'Confirmada',
  rechazada: 'Rechazada',
};

function esHoy(iso: string): boolean {
  return new Date(iso).toDateString() === new Date().toDateString();
}

export function SeTira() {
  const [productos, setProductos] = useState<Producto[]>([]);
  const [busqueda, setBusqueda] = useState('');
  const [productoId, setProductoId] = useState<number | null>(null);
  const [cantidad, setCantidad] = useState('');
  const [motivo, setMotivo] = useState<Motivo | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');

  const [hoy, setHoy] = useState<Merma[]>([]);
  const [cargandoHoy, setCargandoHoy] = useState(true);

  useEffect(() => {
    apiFetch<Producto[]>('/api/productos')
      .then((data) => setProductos(data.filter((p) => p.activo)))
      .catch(() => setProductos([]));
    cargarHoy();
  }, []);

  async function cargarHoy() {
    setCargandoHoy(true);
    try {
      const data = await apiFetch<Merma[]>('/api/merma');
      setHoy(data.filter((m) => esHoy(m.fecha_hora)));
    } catch {
      setHoy([]);
    } finally {
      setCargandoHoy(false);
    }
  }

  const productosFiltrados = useMemo(
    () => productosParaBuscador(productos, busqueda),
    [productos, busqueda]
  );

  const productoElegido = productos.find((p) => p.id === productoId) ?? null;

  function limpiar() {
    setProductoId(null);
    setCantidad('');
    setMotivo(null);
    setBusqueda('');
  }

  async function registrar() {
    setError('');
    setAviso('');
    if (!productoId) {
      setError('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidad);
    if (!cantidad || !(cantidadNum > 0)) {
      setError('La cantidad tiene que ser mayor a cero');
      return;
    }
    if (!motivo) {
      setError('Elegí el motivo');
      return;
    }
    setGuardando(true);
    try {
      await apiFetch('/api/merma', {
        method: 'POST',
        body: JSON.stringify({ producto_id: productoId, cantidad: cantidadNum, motivo }),
      });
      setAviso('Registrado');
      limpiar();
      await cargarHoy();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="panel-seccion" style={{ borderLeftColor: 'var(--rol-vendedora)' }}>
      <h2>Se tira</h2>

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
            className={`compra__producto-btn${
              productoId === p.id ? ' compra__producto-btn--activo' : ''
            }`}
            onClick={() => setProductoId(p.id)}
          >
            {p.nombre}
            <small>por {p.unidad_venta}</small>
          </button>
        ))}
        {productosFiltrados.length === 0 && (
          <p className="compra__sin-datos">No hay productos que coincidan.</p>
        )}
      </div>

      {productoElegido && (
        <>
          <span className="compra__etiqueta">Cantidad ({productoElegido.unidad_venta})</span>
          <input
            className="descarga__input"
            style={{ width: '100%' }}
            type="number"
            inputMode="decimal"
            min="0.01"
            step="0.01"
            value={cantidad}
            onChange={(e) => setCantidad(e.target.value)}
          />

          <span className="compra__etiqueta">Motivo</span>
          <div className="grid-botones-xl">
            {MOTIVOS.map((m) => (
              <button
                key={m.valor}
                type="button"
                className={`btn-seleccionable btn-xl${
                  motivo === m.valor ? ' btn-seleccionable--activo' : ''
                }`}
                onClick={() => setMotivo(m.valor)}
              >
                {m.etiqueta}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-principal btn-xl"
            style={{ marginTop: 14, width: '100%' }}
            onClick={registrar}
            disabled={guardando}
          >
            {guardando ? 'Registrando…' : 'Registrar'}
          </button>
        </>
      )}

      {error && <p className="texto-error">{error}</p>}
      {aviso && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{aviso}</p>}

      <h2 style={{ marginTop: 24 }}>Lo que se tiró hoy</h2>
      {cargandoHoy && <p>Cargando…</p>}
      {!cargandoHoy && hoy.length === 0 && (
        <p className="compra__sin-datos">Todavía no se tiró nada hoy.</p>
      )}
      {!cargandoHoy &&
        hoy.map((m) => (
          <div key={m.id} className="descarga__renglon">
            <div className="descarga__renglon-info">
              <strong>{m.producto_nombre}</strong>
              <span>
                {formatoNumero(m.cantidad)} {m.unidad_venta} · {ETIQUETA_MOTIVO[m.motivo] ?? m.motivo}
              </span>
            </div>
            <span className={`badge-estado badge-estado--${m.estado}`}>
              {ETIQUETA_ESTADO[m.estado] ?? m.estado}
            </span>
          </div>
        ))}
    </div>
  );
}
