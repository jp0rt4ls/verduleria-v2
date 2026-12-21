import { type FormEvent, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha, formatoNumero } from '../../utilidades/formato';
import { CantidadStock } from '../../componentes/CantidadStock';
import { Selector } from '../../componentes/Selector';

interface Sucursal {
  id: number;
  nombre: string;
  es_central: boolean;
  activa: boolean;
  tipo: 'deposito' | 'local';
}

interface FilaStock {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
}

interface Ajuste {
  id: number;
  cantidad: string;
  motivo: string;
  fecha_hora: string;
  producto_nombre: string;
  unidad_venta: string;
  usuario_nombre: string;
}

export default function Stock() {
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [sucursalId, setSucursalId] = useState<number | null>(null);
  const [stock, setStock] = useState<FilaStock[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [productoAjusteId, setProductoAjusteId] = useState<number | ''>('');
  const [cantidadAjuste, setCantidadAjuste] = useState('');
  const [motivoAjuste, setMotivoAjuste] = useState('');
  const [guardandoAjuste, setGuardandoAjuste] = useState(false);
  const [errorAjuste, setErrorAjuste] = useState('');
  const [avisoAjuste, setAvisoAjuste] = useState('');

  const [ajustes, setAjustes] = useState<Ajuste[]>([]);
  const [cargandoAjustes, setCargandoAjustes] = useState(true);

  useEffect(() => {
    async function cargarSucursales() {
      try {
        const data = await apiFetch<Sucursal[]>('/api/sucursales');
        setSucursales(data);
        const central = data.find((s) => s.es_central) ?? data[0];
        if (central) setSucursalId(central.id);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las sucursales');
      }
    }
    cargarSucursales();
  }, []);

  useEffect(() => {
    if (sucursalId == null) return;
    cargarStock();
    cargarAjustes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucursalId]);

  async function cargarStock() {
    if (sucursalId == null) return;
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<FilaStock[]>(`/api/stock?sucursal_id=${sucursalId}`);
      setStock(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el stock');
    } finally {
      setCargando(false);
    }
  }

  async function cargarAjustes() {
    if (sucursalId == null) return;
    setCargandoAjustes(true);
    try {
      const data = await apiFetch<Ajuste[]>(`/api/stock/ajustes?sucursal_id=${sucursalId}`);
      setAjustes(data);
    } catch {
      setAjustes([]);
    } finally {
      setCargandoAjustes(false);
    }
  }

  async function registrarAjuste(e: FormEvent) {
    e.preventDefault();
    setErrorAjuste('');
    setAvisoAjuste('');
    if (sucursalId == null || productoAjusteId === '') {
      setErrorAjuste('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidadAjuste);
    if (!cantidadAjuste || cantidadNum === 0 || Number.isNaN(cantidadNum)) {
      setErrorAjuste('La cantidad no puede ser cero');
      return;
    }
    if (!motivoAjuste.trim()) {
      setErrorAjuste('El motivo es obligatorio');
      return;
    }

    setGuardandoAjuste(true);
    try {
      await apiFetch('/api/stock/ajuste', {
        method: 'POST',
        body: JSON.stringify({
          sucursal_id: sucursalId,
          producto_id: productoAjusteId,
          cantidad: cantidadNum,
          motivo: motivoAjuste.trim(),
        }),
      });
      setAvisoAjuste('Ajuste registrado');
      setProductoAjusteId('');
      setCantidadAjuste('');
      setMotivoAjuste('');
      await Promise.all([cargarStock(), cargarAjustes()]);
    } catch (err) {
      setErrorAjuste(err instanceof ApiError ? err.message : 'No se pudo registrar el ajuste');
    } finally {
      setGuardandoAjuste(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Stock</h1>
        <Selector
          value={sucursalId ?? ''}
          onChange={(e) => setSucursalId(Number(e.target.value))}
        >
          {sucursales.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nombre}
              {s.tipo === 'deposito' ? ' (Depósito)' : ''}
            </option>
          ))}
        </Selector>
      </div>

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Ajuste manual de stock</h2>
        <form className="form-panel" style={{ gap: 12 }} onSubmit={registrarAjuste}>
          <label style={{ color: 'var(--dtinta)' }}>
            Producto
            <Selector
              value={productoAjusteId}
              onChange={(e) => setProductoAjusteId(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">Elegí un producto…</option>
              {stock.map((f) => (
                <option key={f.producto_id} value={f.producto_id}>
                  {f.producto_nombre} (stock actual: {formatoNumero(f.cantidad)} {f.unidad_venta})
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Cantidad (+ suma, − resta)
            <input
              className="input-oscuro"
              type="number"
              step="0.01"
              placeholder="p. ej. -3 o 5"
              value={cantidadAjuste}
              onChange={(e) => setCantidadAjuste(e.target.value)}
            />
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Motivo
            <input
              className="input-oscuro"
              type="text"
              placeholder="p. ej. recuento"
              value={motivoAjuste}
              onChange={(e) => setMotivoAjuste(e.target.value)}
            />
          </label>
          {errorAjuste && <p className="texto-error">{errorAjuste}</p>}
          {avisoAjuste && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoAjuste}</p>}
          <button type="submit" className="btn btn-principal" disabled={guardandoAjuste}>
            {guardandoAjuste ? 'Registrando…' : 'Registrar ajuste'}
          </button>
        </form>

        {!cargandoAjustes && ajustes.length > 0 && (
          <div className="tabla-scroll" style={{ marginTop: 16 }}>
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Cantidad</th>
                  <th>Motivo</th>
                  <th>Usuario</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {ajustes.map((a) => (
                  <tr key={a.id}>
                    <td>{a.producto_nombre}</td>
                    <td>
                      {Number(a.cantidad) > 0 ? '+' : ''}
                      {formatoNumero(a.cantidad)} {a.unidad_venta}
                    </td>
                    <td>{a.motivo}</td>
                    <td>{a.usuario_nombre}</td>
                    <td>{formatoFecha(a.fecha_hora)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <div className="tabla-scroll">
          <table className="tabla-numeros">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Cantidad</th>
                <th>Unidad</th>
              </tr>
            </thead>
            <tbody>
              {stock.map((f) => (
                <tr key={f.producto_id}>
                  <td>{f.producto_nombre}</td>
                  <td>
                    <CantidadStock cantidad={f.cantidad} />
                  </td>
                  <td>{f.unidad_venta}</td>
                </tr>
              ))}
              {stock.length === 0 && (
                <tr>
                  <td colSpan={3}>No hay productos activos.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
