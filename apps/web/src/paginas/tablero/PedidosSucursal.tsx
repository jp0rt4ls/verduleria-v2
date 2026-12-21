import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { formatoFecha } from '../../utilidades/formato';
import { Selector } from '../../componentes/Selector';

interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  unidad_compra: string;
  cantidad: string;
  unidad: string;
  observacion: string | null;
}

interface Pedido {
  id: number;
  numero: string;
  fecha: string;
  sucursal_id: number;
  sucursal_nombre: string;
  pedido_por_nombre: string;
  estado: 'pendiente' | 'confirmado' | 'en_reparto' | 'entregado';
  confirmado_por_nombre: string | null;
  observaciones: string | null;
  renglones: Renglon[];
  transferencia_id: number | null;
}

interface Repartidor {
  id: number;
  nombre: string;
  rol: string;
  activo: boolean;
}

// S5: cada renglón se prepara en bultos O en kg, nunca en los dos — ver
// docs/handoff/S5.md sobre por qué no se intenta adivinar cuál de las dos
// corresponde a partir de la unidad libre que cargó la Encargada en R3.
interface CantidadPreparar {
  modo: 'bultos' | 'kg';
  valor: string;
}

const ETIQUETA_ESTADO: Record<string, string> = {
  pendiente: 'Pendiente',
  confirmado: 'Confirmado',
  en_reparto: 'En reparto',
  entregado: 'Entregado',
};

export default function PedidosSucursal() {
  const [pendientes, setPendientes] = useState<Pedido[]>([]);
  const [historial, setHistorial] = useState<Pedido[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [seleccionado, setSeleccionado] = useState<Pedido | null>(null);
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [guardando, setGuardando] = useState(false);
  const [errorAccion, setErrorAccion] = useState('');

  // S5 · Preparar transferencia ------------------------------------------
  const [aPreparar, setAPreparar] = useState<Pedido | null>(null);
  const [repartidores, setRepartidores] = useState<Repartidor[]>([]);
  const [repartidorId, setRepartidorId] = useState<number | null>(null);
  const [cantidadesPreparar, setCantidadesPreparar] = useState<Record<number, CantidadPreparar>>({});
  const [preparando, setPreparando] = useState(false);
  const [errorPreparar, setErrorPreparar] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const [pend, todos] = await Promise.all([
        apiFetch<Pedido[]>('/api/pedidos-sucursal?estado=pendiente'),
        apiFetch<Pedido[]>('/api/pedidos-sucursal'),
      ]);
      setPendientes(pend);
      setHistorial(todos.filter((p) => p.estado !== 'pendiente'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los pedidos');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  function abrirDetalle(pedido: Pedido) {
    setSeleccionado(pedido);
    setErrorAccion('');
    const iniciales: Record<number, string> = {};
    for (const r of pedido.renglones) {
      iniciales[r.id] = r.cantidad;
    }
    setCantidades(iniciales);
  }

  function cerrarDetalle() {
    setSeleccionado(null);
  }

  async function confirmar() {
    if (!seleccionado) return;
    setErrorAccion('');

    const renglones = seleccionado.renglones.map((r) => ({
      id: r.id,
      cantidad: Number(cantidades[r.id]),
    }));
    if (renglones.some((r) => !(r.cantidad > 0))) {
      setErrorAccion('Todas las cantidades tienen que ser mayores a cero');
      return;
    }

    setGuardando(true);
    try {
      await apiFetch(`/api/pedidos-sucursal/${seleccionado.id}/confirmar`, {
        method: 'PUT',
        body: JSON.stringify({ renglones }),
      });
      cerrarDetalle();
      await cargar();
    } catch (err) {
      setErrorAccion(err instanceof ApiError ? err.message : 'No se pudo confirmar el pedido');
    } finally {
      setGuardando(false);
    }
  }

  async function abrirPreparar(pedido: Pedido) {
    setAPreparar(pedido);
    setErrorPreparar('');
    setRepartidorId(null);
    setCantidadesPreparar({});
    try {
      const usuarios = await apiFetch<Repartidor[]>('/api/usuarios');
      setRepartidores(usuarios.filter((u) => u.rol === 'repartidor' && u.activo));
    } catch {
      setRepartidores([]);
    }
  }

  function cerrarPreparar() {
    setAPreparar(null);
  }

  async function prepararTransferencia() {
    if (!aPreparar) return;
    setErrorPreparar('');
    if (!repartidorId) {
      setErrorPreparar('Elegí el repartidor');
      return;
    }

    const renglones: { producto_id: number; cantidad_bultos?: number; cantidad_kg?: number }[] = [];
    for (const r of aPreparar.renglones) {
      const c = cantidadesPreparar[r.id];
      const valor = Number(c?.valor);
      if (!c?.valor || !(valor > 0)) {
        setErrorPreparar(`Cargá la cantidad de ${r.producto_nombre} en bultos o en kg`);
        return;
      }
      renglones.push({
        producto_id: r.producto_id,
        ...(c.modo === 'bultos' ? { cantidad_bultos: valor } : { cantidad_kg: valor }),
      });
    }

    setPreparando(true);
    try {
      await apiFetch('/api/transferencias', {
        method: 'POST',
        body: JSON.stringify({ pedido_id: aPreparar.id, repartidor_id: repartidorId, renglones }),
      });
      cerrarPreparar();
      await cargar();
    } catch (err) {
      setErrorPreparar(err instanceof ApiError ? err.message : 'No se pudo preparar la transferencia');
    } finally {
      setPreparando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Pedidos de sucursal</h1>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="compras-lista">
            {pendientes.length === 0 && (
              <p className="compra__sin-datos">No hay pedidos pendientes.</p>
            )}
            {pendientes.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`compras-lista__item${
                  seleccionado?.id === p.id ? ' compras-lista__item--activo' : ''
                }`}
                onClick={() => abrirDetalle(p)}
              >
                <span className="compras-lista__info">
                  <strong>{p.sucursal_nombre}</strong>
                  <span>
                    {p.numero} · {formatoFecha(p.fecha)} · pedido por: {p.pedido_por_nombre}
                  </span>
                </span>
                <span className="badge-estado badge-estado--pendiente">Pendiente</span>
              </button>
            ))}
          </div>

          {seleccionado && (
            <div className="compras-detalle">
              <div className="compras-detalle__renglones">
                <h2>
                  {seleccionado.sucursal_nombre} <small>({seleccionado.numero})</small>
                </h2>
                {seleccionado.observaciones && <p>"{seleccionado.observaciones}"</p>}
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Cantidad pedida</th>
                        <th>Observación</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seleccionado.renglones.map((r) => (
                        <tr key={r.id}>
                          <td>
                            {r.producto_nombre}
                            <br />
                            <small>por {r.unidad}</small>
                          </td>
                          <td>
                            <input
                              className="input-celda"
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={cantidades[r.id] ?? ''}
                              onChange={(e) =>
                                setCantidades((actual) => ({ ...actual, [r.id]: e.target.value }))
                              }
                            />
                          </td>
                          <td>{r.observacion ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {errorAccion && <p className="texto-error">{errorAccion}</p>}

                <div className="compras-detalle__acciones">
                  <button
                    type="button"
                    className="btn btn-principal"
                    onClick={confirmar}
                    disabled={guardando}
                  >
                    {guardando ? 'Confirmando…' : 'Confirmar pedido'}
                  </button>
                  <button type="button" className="btn btn-secundario" onClick={cerrarDetalle}>
                    Cerrar
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="seccion__cabecera" style={{ marginTop: 28 }}>
            <h1>Historial de pedidos</h1>
          </div>
          <div className="tabla-scroll">
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Número</th>
                  <th>Fecha</th>
                  <th>Sucursal</th>
                  <th>Pedido por</th>
                  <th>Confirmado por</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {historial.map((p) => (
                  <tr key={p.id}>
                    <td>{p.numero}</td>
                    <td>{formatoFecha(p.fecha)}</td>
                    <td>{p.sucursal_nombre}</td>
                    <td>{p.pedido_por_nombre}</td>
                    <td>{p.confirmado_por_nombre ?? '—'}</td>
                    <td>
                      <span className={`badge-estado badge-estado--${p.estado}`}>
                        {ETIQUETA_ESTADO[p.estado] ?? p.estado}
                      </span>
                    </td>
                    <td>
                      {p.estado === 'confirmado' && p.transferencia_id == null && (
                        <button type="button" className="btn btn-secundario" onClick={() => abrirPreparar(p)}>
                          Preparar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {historial.length === 0 && (
                  <tr>
                    <td colSpan={7}>Todavía no hay pedidos confirmados.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {aPreparar && (
        <Modal titulo={`Preparar transferencia — ${aPreparar.numero}`} onCerrar={cerrarPreparar} ancho>
          <div className="form-panel">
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

            <div className="tabla-scroll">
              <table className="tabla-numeros">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Pedido</th>
                    <th>Bultos</th>
                    <th>Kg</th>
                  </tr>
                </thead>
                <tbody>
                  {aPreparar.renglones.map((r) => {
                    const c = cantidadesPreparar[r.id] ?? { modo: 'kg' as const, valor: '' };
                    return (
                      <tr key={r.id}>
                        <td>{r.producto_nombre}</td>
                        <td>
                          {r.cantidad} {r.unidad}
                        </td>
                        <td>
                          <input
                            className="input-celda"
                            type="number"
                            step="0.01"
                            min="0.01"
                            disabled={c.modo === 'kg' && c.valor !== ''}
                            value={c.modo === 'bultos' ? c.valor : ''}
                            onChange={(e) =>
                              setCantidadesPreparar((actual) => ({
                                ...actual,
                                [r.id]: { modo: 'bultos', valor: e.target.value },
                              }))
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input-celda"
                            type="number"
                            step="0.01"
                            min="0.01"
                            disabled={c.modo === 'bultos' && c.valor !== ''}
                            value={c.modo === 'kg' ? c.valor : ''}
                            onChange={(e) =>
                              setCantidadesPreparar((actual) => ({
                                ...actual,
                                [r.id]: { modo: 'kg', valor: e.target.value },
                              }))
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {errorPreparar && <p className="texto-error">{errorPreparar}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={cerrarPreparar}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-principal"
                onClick={prepararTransferencia}
                disabled={preparando}
              >
                {preparando ? 'Preparando…' : 'Preparar transferencia'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
