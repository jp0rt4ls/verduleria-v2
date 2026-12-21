import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { BarraSuperior } from '../componentes/BarraSuperior';
import { CantidadStock } from '../componentes/CantidadStock';
import { RecepcionTransferencias } from '../componentes/RecepcionTransferencias';
import { SeTira } from '../componentes/SeTira';
import { useAuth } from '../auth/AuthContext';
import { COLOR_ROL } from '../auth/roles';
import { SueloClaro } from '../layouts/SueloClaro';
import { formatoFecha, formatoFechaCorta, formatoNumero, formatearPesos } from '../utilidades/formato';

interface MermaPendiente {
  id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  motivo: string;
  cargado_por_nombre: string;
  fecha_hora: string;
}

interface FilaStock {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
}

const ETIQUETA_MOTIVO: Record<string, string> = {
  se_paso: 'Se pasó',
  vino_mal: 'Vino mal',
  se_rompio: 'Se rompió',
};

const ETIQUETA_ESTADO_CIERRE: Record<string, string> = {
  cerrado: 'Cerrado',
  revisado: 'Revisado',
  observado: 'Observado',
};

// R3 · Pedido a Central --------------------------------------------------

interface ProductoDeposito {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
}

interface RenglonPedidoForm {
  producto_id: number;
  producto_nombre: string;
  cantidad: string;
  unidad: string;
}

interface RenglonPedido {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  unidad: string;
  observacion: string | null;
}

interface Pedido {
  id: number;
  numero: string;
  fecha: string;
  estado: 'pendiente' | 'confirmado' | 'en_reparto' | 'entregado';
  observaciones: string | null;
  renglones: RenglonPedido[];
}

const ETIQUETA_ESTADO_PEDIDO: Record<Pedido['estado'], string> = {
  pendiente: 'Pendiente',
  confirmado: 'Confirmado',
  en_reparto: 'En reparto',
  entregado: 'Entregado',
};

// S7 · Cierre de caja -----------------------------------------------------

interface CierreVendedora {
  id: number;
  usuario_nombre: string;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  confirmado_por: number | null;
  confirmado_por_nombre: string | null;
}

// C1: el Cajero puede "Observar" un cierre (nota obligatoria) — la Encargada
// lo ve acá y puede recontar y corregir; el anterior queda como historial
// (nunca se borra, ver docs/handoff/C1.md).
type EstadoCierreSucursal = 'cerrado' | 'revisado' | 'observado';

interface CierreSucursal {
  id: number;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  usuario_nombre: string;
  creado_en: string;
  estado: EstadoCierreSucursal;
  nota_observacion: string | null;
  historial_anterior: {
    id: number;
    esperado_efectivo: string;
    contado_efectivo: string;
    diferencia: string;
    usuario_nombre: string;
    creado_en: string;
  }[];
}

interface ResumenSucursal {
  fecha: string;
  vendedoras: CierreVendedora[];
  cierre_sucursal: CierreSucursal | null;
}

// Sin una diferencia "grande" acordada con Verdulería Ejemplo, se marca en ámbar toda
// diferencia distinta de cero y en rojo la que supera el 10% del stock
// teórico (o cualquier diferencia cuando el teórico es 0) — documentado en
// docs/handoff/S4.md por si Verdulería Ejemplo pide otro umbral.
function claseDiferencia(diferencia: number, teorica: number): string {
  if (diferencia === 0) return 'conteo-fila__diferencia--ok';
  const umbral = Math.max(1, teorica * 0.1);
  return Math.abs(diferencia) <= umbral
    ? 'conteo-fila__diferencia--aviso'
    : 'conteo-fila__diferencia--critico';
}

export default function Sucursal() {
  const { usuario } = useAuth();

  const [pendientes, setPendientes] = useState<MermaPendiente[]>([]);
  const [cargandoPendientes, setCargandoPendientes] = useState(true);
  const [errorPendientes, setErrorPendientes] = useState('');
  const [resolviendoId, setResolviendoId] = useState<number | null>(null);
  const [confirmandoTodas, setConfirmandoTodas] = useState(false);

  const [stock, setStock] = useState<FilaStock[]>([]);
  const [cargandoStock, setCargandoStock] = useState(true);
  const [errorStock, setErrorStock] = useState('');
  const [valoresConteo, setValoresConteo] = useState<Record<number, string>>({});
  const [guardandoConteo, setGuardandoConteo] = useState(false);
  const [errorConteo, setErrorConteo] = useState('');
  const [avisoConteo, setAvisoConteo] = useState('');

  // R3 · Pedido a Central
  const [productosDeposito, setProductosDeposito] = useState<ProductoDeposito[]>([]);
  const [busquedaPedido, setBusquedaPedido] = useState('');
  const [productoPedidoId, setProductoPedidoId] = useState<number | null>(null);
  const [cantidadPedido, setCantidadPedido] = useState('');
  const [unidadPedido, setUnidadPedido] = useState('');
  const [renglonesPedido, setRenglonesPedido] = useState<RenglonPedidoForm[]>([]);
  const [observacionesPedido, setObservacionesPedido] = useState('');
  const [guardandoPedido, setGuardandoPedido] = useState(false);
  const [errorPedido, setErrorPedido] = useState('');
  const [avisoPedido, setAvisoPedido] = useState('');
  const [misPedidos, setMisPedidos] = useState<Pedido[]>([]);
  const [cargandoPedidos, setCargandoPedidos] = useState(true);

  // S7 · Cierre de caja
  const [resumenCierre, setResumenCierre] = useState<ResumenSucursal | null>(null);
  const [cargandoCierre, setCargandoCierre] = useState(true);
  const [confirmandoId, setConfirmandoId] = useState<number | null>(null);
  const [errorCierre, setErrorCierre] = useState('');
  const [observacionesCierreSucursal, setObservacionesCierreSucursal] = useState('');
  const [cerrandoSucursal, setCerrandoSucursal] = useState(false);

  const productosDepositoFiltrados = useMemo(() => {
    const texto = busquedaPedido.trim().toLowerCase();
    if (!texto) return productosDeposito.slice(0, 30);
    return productosDeposito
      .filter((p) => p.producto_nombre.toLowerCase().includes(texto))
      .slice(0, 30);
  }, [productosDeposito, busquedaPedido]);

  async function cargarPendientes() {
    setCargandoPendientes(true);
    setErrorPendientes('');
    try {
      const data = await apiFetch<MermaPendiente[]>('/api/merma?estado=pendiente');
      setPendientes(data);
    } catch (err) {
      setErrorPendientes(
        err instanceof ApiError ? err.message : 'No se pudo cargar la merma por confirmar'
      );
    } finally {
      setCargandoPendientes(false);
    }
  }

  async function cargarStock() {
    setCargandoStock(true);
    setErrorStock('');
    try {
      const data = await apiFetch<FilaStock[]>('/api/stock');
      setStock(data);
    } catch (err) {
      setErrorStock(err instanceof ApiError ? err.message : 'No se pudo cargar el stock');
    } finally {
      setCargandoStock(false);
    }
  }

  async function cargarProductosDeposito() {
    try {
      const data = await apiFetch<ProductoDeposito[]>('/api/pedidos-sucursal/stock-deposito');
      setProductosDeposito(data);
    } catch {
      setProductosDeposito([]);
    }
  }

  async function cargarMisPedidos() {
    setCargandoPedidos(true);
    try {
      const data = await apiFetch<Pedido[]>('/api/pedidos-sucursal');
      setMisPedidos(data);
    } catch {
      setMisPedidos([]);
    } finally {
      setCargandoPedidos(false);
    }
  }

  async function cargarResumenCierre() {
    setCargandoCierre(true);
    try {
      const data = await apiFetch<ResumenSucursal>('/api/cierres-caja/resumen-sucursal');
      setResumenCierre(data);
    } catch {
      setResumenCierre(null);
    } finally {
      setCargandoCierre(false);
    }
  }

  useEffect(() => {
    cargarPendientes();
    cargarStock();
    cargarProductosDeposito();
    cargarMisPedidos();
    cargarResumenCierre();
  }, []);

  async function confirmarCierreVendedora(id: number) {
    setConfirmandoId(id);
    setErrorCierre('');
    try {
      await apiFetch(`/api/cierres-caja/${id}/confirmar`, { method: 'PUT' });
      await cargarResumenCierre();
    } catch (err) {
      setErrorCierre(err instanceof ApiError ? err.message : 'No se pudo confirmar el cierre');
    } finally {
      setConfirmandoId(null);
    }
  }

  async function cerrarSucursal() {
    setErrorCierre('');
    setCerrandoSucursal(true);
    try {
      await apiFetch('/api/cierres-caja/sucursal', {
        method: 'POST',
        body: JSON.stringify({
          observaciones: observacionesCierreSucursal.trim() ? observacionesCierreSucursal.trim() : undefined,
        }),
      });
      setObservacionesCierreSucursal('');
      await cargarResumenCierre();
    } catch (err) {
      setErrorCierre(err instanceof ApiError ? err.message : 'No se pudo cerrar la sucursal');
    } finally {
      setCerrandoSucursal(false);
    }
  }

  async function resolver(id: number, accion: 'confirmar' | 'rechazar') {
    setResolviendoId(id);
    setErrorPendientes('');
    try {
      await apiFetch(`/api/merma/${id}/${accion}`, { method: 'PUT' });
      await cargarPendientes();
      if (accion === 'confirmar') await cargarStock();
    } catch (err) {
      setErrorPendientes(err instanceof ApiError ? err.message : 'No se pudo resolver la merma');
    } finally {
      setResolviendoId(null);
    }
  }

  async function confirmarTodas() {
    setConfirmandoTodas(true);
    setErrorPendientes('');
    try {
      for (const m of pendientes) {
        await apiFetch(`/api/merma/${m.id}/confirmar`, { method: 'PUT' });
      }
      await cargarPendientes();
      await cargarStock();
    } catch (err) {
      setErrorPendientes(
        err instanceof ApiError ? err.message : 'No se pudieron confirmar todas'
      );
    } finally {
      setConfirmandoTodas(false);
    }
  }

  async function registrarConteo() {
    setErrorConteo('');
    setAvisoConteo('');
    if (!usuario?.sucursal_id) return;

    const renglones = stock
      .filter((f) => (valoresConteo[f.producto_id] ?? '').trim() !== '')
      .map((f) => ({
        producto_id: f.producto_id,
        cantidad_fisica: Number(valoresConteo[f.producto_id]),
      }));
    if (renglones.length === 0) {
      setErrorConteo('Contá al menos un producto');
      return;
    }
    if (renglones.some((r) => !Number.isFinite(r.cantidad_fisica) || r.cantidad_fisica < 0)) {
      setErrorConteo('La cantidad física no puede ser negativa');
      return;
    }

    setGuardandoConteo(true);
    try {
      const resultado = await apiFetch<{ diferencia: string }[]>('/api/conteos', {
        method: 'POST',
        body: JSON.stringify({ sucursal_id: usuario.sucursal_id, renglones }),
      });
      const conDiferencia = resultado.filter((r) => Number(r.diferencia) !== 0).length;
      setAvisoConteo(
        conDiferencia > 0
          ? `Conteo registrado: ${conDiferencia} producto(s) con diferencia, ya ajustados.`
          : 'Conteo registrado, sin diferencias.'
      );
      setValoresConteo({});
      await cargarStock();
    } catch (err) {
      setErrorConteo(err instanceof ApiError ? err.message : 'No se pudo registrar el conteo');
    } finally {
      setGuardandoConteo(false);
    }
  }

  function elegirProductoPedido(p: ProductoDeposito) {
    setProductoPedidoId(p.producto_id);
    setUnidadPedido(p.unidad_venta);
  }

  function agregarRenglonPedido() {
    setErrorPedido('');
    if (!productoPedidoId) {
      setErrorPedido('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidadPedido);
    if (!cantidadPedido || !(cantidadNum > 0)) {
      setErrorPedido('La cantidad tiene que ser mayor a cero');
      return;
    }
    if (!unidadPedido.trim()) {
      setErrorPedido('Falta la unidad');
      return;
    }
    const producto = productosDeposito.find((p) => p.producto_id === productoPedidoId);
    if (!producto) return;

    setRenglonesPedido((actual) => [
      ...actual,
      {
        producto_id: producto.producto_id,
        producto_nombre: producto.producto_nombre,
        cantidad: cantidadPedido,
        unidad: unidadPedido.trim(),
      },
    ]);
    setProductoPedidoId(null);
    setCantidadPedido('');
    setUnidadPedido('');
    setBusquedaPedido('');
  }

  function quitarRenglonPedido(indice: number) {
    setRenglonesPedido((actual) => actual.filter((_, i) => i !== indice));
  }

  async function enviarPedido() {
    setErrorPedido('');
    setAvisoPedido('');
    if (renglonesPedido.length === 0) {
      setErrorPedido('Agregá al menos un renglón');
      return;
    }
    setGuardandoPedido(true);
    try {
      const nuevo = await apiFetch<Pedido>('/api/pedidos-sucursal', {
        method: 'POST',
        body: JSON.stringify({
          observaciones: observacionesPedido.trim() ? observacionesPedido.trim() : null,
          renglones: renglonesPedido.map((r) => ({
            producto_id: r.producto_id,
            cantidad: Number(r.cantidad),
            unidad: r.unidad,
          })),
        }),
      });
      setAvisoPedido(`Pedido ${nuevo.numero} enviado`);
      setRenglonesPedido([]);
      setObservacionesPedido('');
      await cargarMisPedidos();
    } catch (err) {
      setErrorPedido(err instanceof ApiError ? err.message : 'No se pudo enviar el pedido');
    } finally {
      setGuardandoPedido(false);
    }
  }

  if (!usuario) return null;

  return (
    <SueloClaro>
      <BarraSuperior titulo="Sucursal" />
      <main className="contenido">
        <RecepcionTransferencias colorBorde={COLOR_ROL[usuario.rol]} />

        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <h2>Pedido a Central</h2>
          <p className="compra__sin-datos" style={{ marginTop: -6 }}>
            Fecha: {formatoFechaCorta(new Date().toISOString())}
          </p>

          <input
            className="compra__buscador"
            type="text"
            placeholder="Buscar producto…"
            value={busquedaPedido}
            onChange={(e) => setBusquedaPedido(e.target.value)}
          />
          <div className="compra__productos">
            {productosDepositoFiltrados.map((p) => (
              <button
                key={p.producto_id}
                type="button"
                className={`compra__producto-btn${
                  productoPedidoId === p.producto_id ? ' compra__producto-btn--activo' : ''
                }`}
                onClick={() => elegirProductoPedido(p)}
              >
                {p.producto_nombre}
                <small>
                  disponible: <CantidadStock cantidad={p.cantidad} unidad={p.unidad_venta} />
                </small>
              </button>
            ))}
            {productosDepositoFiltrados.length === 0 && (
              <p className="compra__sin-datos">No hay productos que coincidan.</p>
            )}
          </div>

          <div className="compra__renglon-form">
            <label>
              Cantidad
              <input
                type="number"
                min="0.01"
                step="0.01"
                inputMode="decimal"
                value={cantidadPedido}
                onChange={(e) => setCantidadPedido(e.target.value)}
              />
            </label>
            <label>
              Unidad
              <input
                type="text"
                value={unidadPedido}
                onChange={(e) => setUnidadPedido(e.target.value)}
              />
            </label>
            <button type="button" className="btn btn-principal btn-xl" onClick={agregarRenglonPedido}>
              Agregar renglón
            </button>
          </div>

          {renglonesPedido.length > 0 && (
            <table className="tabla-renglones">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Cantidad</th>
                  <th>Unidad</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {renglonesPedido.map((r, i) => (
                  <tr key={i}>
                    <td>{r.producto_nombre}</td>
                    <td>{r.cantidad}</td>
                    <td>{r.unidad}</td>
                    <td>
                      <button
                        type="button"
                        className="compra__quitar-renglon"
                        onClick={() => quitarRenglonPedido(i)}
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

          <label style={{ display: 'block', marginTop: 14, fontWeight: 700, color: 'var(--tinta2)' }}>
            Observaciones (opcional)
            <textarea
              className="compra__textarea"
              placeholder="Notas para Central…"
              value={observacionesPedido}
              onChange={(e) => setObservacionesPedido(e.target.value)}
            />
          </label>

          {errorPedido && <p className="texto-error">{errorPedido}</p>}
          {avisoPedido && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoPedido}</p>}
          <button
            type="button"
            className="btn btn-principal btn-xl"
            style={{ marginTop: 10 }}
            onClick={enviarPedido}
            disabled={guardandoPedido || renglonesPedido.length === 0}
          >
            {guardandoPedido ? 'Enviando…' : 'Enviar pedido'}
          </button>

          <h3 style={{ marginTop: 24 }}>Mis pedidos anteriores</h3>
          {cargandoPedidos && <p>Cargando…</p>}
          {!cargandoPedidos && misPedidos.length === 0 && (
            <p className="compra__sin-datos">Todavía no hiciste ningún pedido.</p>
          )}
          {misPedidos.map((p) => (
            <div key={p.id} className="merma-fila">
              <div className="merma-fila__info">
                <strong>{p.numero}</strong>
                <span>
                  {formatoFecha(p.fecha)} · {p.renglones.length} renglón(es)
                </span>
              </div>
              <span className={`badge-estado badge-estado--${p.estado}`}>
                {ETIQUETA_ESTADO_PEDIDO[p.estado]}
              </span>
            </div>
          ))}
        </div>

        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <div className="seccion__cabecera" style={{ marginBottom: 4 }}>
            <h2 style={{ margin: 0 }}>Merma por confirmar</h2>
            {pendientes.length > 0 && (
              <button
                type="button"
                className="btn btn-principal"
                onClick={confirmarTodas}
                disabled={confirmandoTodas || resolviendoId != null}
              >
                {confirmandoTodas ? 'Confirmando…' : 'Confirmar todas'}
              </button>
            )}
          </div>

          {cargandoPendientes && <p>Cargando…</p>}
          {errorPendientes && <p className="texto-error">{errorPendientes}</p>}
          {!cargandoPendientes && !errorPendientes && pendientes.length === 0 && (
            <p className="compra__sin-datos">No hay merma esperando confirmación.</p>
          )}
          {!cargandoPendientes &&
            pendientes.map((m) => (
              <div key={m.id} className="merma-fila">
                <div className="merma-fila__info">
                  <strong>{m.producto_nombre}</strong>
                  <span>
                    {formatoNumero(m.cantidad)} {m.unidad_venta} · {ETIQUETA_MOTIVO[m.motivo] ?? m.motivo} ·{' '}
                    {m.cargado_por_nombre} · {formatoFecha(m.fecha_hora)}
                  </span>
                </div>
                <div className="merma-fila__acciones">
                  <button
                    type="button"
                    className="btn btn-principal"
                    onClick={() => resolver(m.id, 'confirmar')}
                    disabled={resolviendoId === m.id || confirmandoTodas}
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    className="btn btn-anular"
                    onClick={() => resolver(m.id, 'rechazar')}
                    disabled={resolviendoId === m.id || confirmandoTodas}
                  >
                    Rechazar
                  </button>
                </div>
              </div>
            ))}
        </div>

        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <h2>Conteo de stock</h2>

          {cargandoStock && <p>Cargando…</p>}
          {errorStock && <p className="texto-error">{errorStock}</p>}
          {!cargandoStock &&
            !errorStock &&
            stock.map((f) => {
              const valor = valoresConteo[f.producto_id] ?? '';
              const teorica = Number(f.cantidad);
              const diferencia = valor.trim() !== '' ? Number(valor) - teorica : null;
              return (
                <div key={f.producto_id} className="conteo-fila">
                  <div className="conteo-fila__info">
                    <strong>{f.producto_nombre}</strong>
                    <span className="conteo-fila__teorica">
                      Stock teórico: <CantidadStock cantidad={f.cantidad} unidad={f.unidad_venta} />
                    </span>
                    {diferencia != null && diferencia !== 0 && (
                      <span className={`conteo-fila__diferencia ${claseDiferencia(diferencia, teorica)}`}>
                        Diferencia: {diferencia > 0 ? '+' : ''}
                        {formatoNumero(diferencia)} {f.unidad_venta}
                      </span>
                    )}
                  </div>
                  <input
                    className="descarga__input"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    placeholder="Contado"
                    value={valor}
                    onChange={(e) =>
                      setValoresConteo((actual) => ({ ...actual, [f.producto_id]: e.target.value }))
                    }
                  />
                </div>
              );
            })}

          {errorConteo && <p className="texto-error">{errorConteo}</p>}
          {avisoConteo && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoConteo}</p>}

          <button
            type="button"
            className="btn btn-principal btn-xl"
            style={{ marginTop: 14 }}
            onClick={registrarConteo}
            disabled={guardandoConteo || cargandoStock}
          >
            {guardandoConteo ? 'Registrando…' : 'Registrar conteo'}
          </button>
        </div>

        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <h2>Cierre de caja</h2>

          {cargandoCierre && <p>Cargando…</p>}

          {!cargandoCierre && resumenCierre && (
            <>
              <h3 style={{ marginTop: 0 }}>Cierres de vendedora de hoy</h3>
              {resumenCierre.vendedoras.length === 0 && (
                <p className="compra__sin-datos">Todavía no hay ninguna vendedora que haya cerrado hoy.</p>
              )}
              {resumenCierre.vendedoras.map((c) => (
                <div key={c.id} className="merma-fila">
                  <div className="merma-fila__info">
                    <strong>{c.usuario_nombre}</strong>
                    <span>
                      Esperado {formatearPesos(c.esperado_efectivo)} · Contado {formatearPesos(c.contado_efectivo)} ·
                      Diferencia{' '}
                      <span
                        style={{
                          color: Number(c.diferencia) === 0 ? 'var(--ok)' : 'var(--critico)',
                          fontWeight: 700,
                        }}
                      >
                        {formatearPesos(c.diferencia)}
                      </span>
                    </span>
                  </div>
                  {c.confirmado_por_nombre ? (
                    <span className="badge-estado badge-estado--confirmada">
                      Confirmado por {c.confirmado_por_nombre}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-principal"
                      onClick={() => confirmarCierreVendedora(c.id)}
                      disabled={confirmandoId === c.id}
                    >
                      {confirmandoId === c.id ? 'Confirmando…' : 'Confirmar'}
                    </button>
                  )}
                </div>
              ))}

              {errorCierre && <p className="texto-error">{errorCierre}</p>}

              {resumenCierre.cierre_sucursal && (
                <>
                  <h3>
                    Sucursal cerrada hoy{' '}
                    <span className={`badge-estado badge-estado--${resumenCierre.cierre_sucursal.estado}`}>
                      {ETIQUETA_ESTADO_CIERRE[resumenCierre.cierre_sucursal.estado]}
                    </span>
                  </h3>
                  <div className="tabla-scroll">
                    <table className="tabla-numeros">
                      <thead>
                        <tr>
                          <th>Esperado (efectivo)</th>
                          <th>Contado</th>
                          <th>Diferencia</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="celda-precio">
                            {formatearPesos(resumenCierre.cierre_sucursal.esperado_efectivo)}
                          </td>
                          <td className="celda-precio">
                            {formatearPesos(resumenCierre.cierre_sucursal.contado_efectivo)}
                          </td>
                          <td
                            className="celda-precio"
                            style={{
                              color:
                                Number(resumenCierre.cierre_sucursal.diferencia) === 0
                                  ? 'var(--ok)'
                                  : 'var(--critico)',
                              fontWeight: 700,
                            }}
                          >
                            {formatearPesos(resumenCierre.cierre_sucursal.diferencia)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* C1: el Cajero observó este cierre — se puede recontar y
                      corregir con el mismo formulario de abajo; el conteo de
                      hoy queda como historial, no se pierde. */}
                  {resumenCierre.cierre_sucursal.estado === 'observado' && (
                    <p className="texto-error" style={{ marginTop: 10 }}>
                      El Cajero observó este cierre: "{resumenCierre.cierre_sucursal.nota_observacion}". Recontá el
                      efectivo y cerrá de nuevo para corregirlo.
                    </p>
                  )}

                  {resumenCierre.cierre_sucursal.historial_anterior.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <p style={{ fontWeight: 700, color: 'var(--tinta2)' }}>
                        Conteos anteriores de hoy ({resumenCierre.cierre_sucursal.historial_anterior.length}):
                      </p>
                      {resumenCierre.cierre_sucursal.historial_anterior.map((h) => (
                        <p key={h.id} style={{ color: 'var(--tinta3)', fontSize: '0.9rem' }}>
                          {formatoFecha(h.creado_en)}: esperado {formatearPesos(h.esperado_efectivo)}, contado{' '}
                          {formatearPesos(h.contado_efectivo)}, diferencia {formatearPesos(h.diferencia)}
                        </p>
                      ))}
                    </div>
                  )}
                </>
              )}

              {(!resumenCierre.cierre_sucursal || resumenCierre.cierre_sucursal.estado === 'observado') && (
                <>
                  <label style={{ display: 'block', marginTop: 14, fontWeight: 700, color: 'var(--tinta2)' }}>
                    Observaciones (opcional)
                    <textarea
                      className="compra__textarea"
                      placeholder="Notas del cierre de la sucursal…"
                      value={observacionesCierreSucursal}
                      onChange={(e) => setObservacionesCierreSucursal(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-principal btn-xl"
                    style={{ marginTop: 10 }}
                    onClick={cerrarSucursal}
                    disabled={
                      cerrandoSucursal ||
                      resumenCierre.vendedoras.some((c) => c.confirmado_por == null)
                    }
                  >
                    {cerrandoSucursal
                      ? 'Cerrando…'
                      : resumenCierre.cierre_sucursal
                        ? 'Recontar y corregir'
                        : 'Cerrar sucursal'}
                  </button>
                  {resumenCierre.vendedoras.some((c) => c.confirmado_por == null) && (
                    <p className="compra__sin-datos">Confirmá todos los cierres de vendedora para poder cerrar.</p>
                  )}
                </>
              )}
            </>
          )}
        </div>

        <SeTira />
      </main>
    </SueloClaro>
  );
}
