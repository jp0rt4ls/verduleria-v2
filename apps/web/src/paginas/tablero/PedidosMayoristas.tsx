import { useEffect, useMemo, useState } from 'react';
import { apiFetch, apiFetchBlob, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { formatoFecha, formatoNumero, formatearPesos } from '../../utilidades/formato';
import { productosParaBuscador } from '../../utilidades/productos';
import { Selector } from '../../componentes/Selector';

type EstadoPedido = 'pedido' | 'en_ruta' | 'entregado' | 'facturado';
type Categoria = 'municipalidad' | 'hospital' | 'carcel' | 'escuela' | 'otro';
type MotivoMerma = 'se_paso' | 'vino_mal' | 'se_rompio';

interface ClienteMayorista {
  cliente_id: number;
  nombre: string;
  telefono: string | null;
  activo: boolean;
  categoria: Categoria | null;
  plazo_dias: number | null;
  contacto: string | null;
}

interface Repartidor {
  id: number;
  nombre: string;
  rol: string;
  activo: boolean;
}

interface Producto {
  id: number;
  nombre: string;
  unidad_venta: string;
  precio_mayorista: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface RenglonForm {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_pedida: string;
  precio_unitario: string;
}

interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_pedida: string;
  cantidad_entregada: string | null;
  precio_unitario: string;
  devolucion_resuelta: boolean;
  devolucion_destino: 'stock' | 'merma' | null;
}

interface Remito {
  id: number;
  numero: string;
  firma_adjunto_id: number | null;
  foto_adjunto_id: number | null;
  recibido_por_nombre: string;
  fecha_hora: string;
}

interface Pedido {
  id: number;
  numero: string;
  cliente_id: number;
  cliente_nombre: string;
  fecha_pedido: string;
  fecha_entrega: string | null;
  repartidor_id: number;
  repartidor_nombre: string;
  estado: EstadoPedido;
  total: string | null;
  anulado: boolean;
  anulado_por: number | null;
  motivo_anulacion: string | null;
  renglones: Renglon[];
  remito: Remito | null;
}

const ETIQUETA_ESTADO: Record<string, string> = {
  pedido: 'Armado',
  en_ruta: 'En ruta',
  entregado: 'Entregado',
  facturado: 'Facturado',
  anulada: 'Anulado',
};

const ETIQUETA_CATEGORIA: Record<Categoria, string> = {
  municipalidad: 'Municipalidad',
  hospital: 'Hospital',
  carcel: 'Cárcel',
  escuela: 'Escuela',
  otro: 'Otro',
};

const ETIQUETA_MOTIVO_MERMA: Record<MotivoMerma, string> = {
  se_paso: 'Se pasó',
  vino_mal: 'Vino mal',
  se_rompio: 'Se rompió',
};

export default function PedidosMayoristas() {
  const [clientes, setClientes] = useState<ClienteMayorista[]>([]);
  const [repartidores, setRepartidores] = useState<Repartidor[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);

  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  // Nuevo cliente mayorista (inline, dentro de "Armar pedido") -------------
  const [mostrarNuevoCliente, setMostrarNuevoCliente] = useState(false);
  const [ncNombre, setNcNombre] = useState('');
  const [ncTelefono, setNcTelefono] = useState('');
  const [ncCategoria, setNcCategoria] = useState<Categoria>('otro');
  const [ncPlazo, setNcPlazo] = useState('30');
  const [ncContacto, setNcContacto] = useState('');
  const [guardandoCliente, setGuardandoCliente] = useState(false);
  const [errorCliente, setErrorCliente] = useState('');

  // Armar pedido -------------------------------------------------------------
  const [clienteId, setClienteId] = useState<number | ''>('');
  const [repartidorId, setRepartidorId] = useState<number | ''>('');
  const [fechaEntrega, setFechaEntrega] = useState('');
  const [renglones, setRenglones] = useState<RenglonForm[]>([]);
  const [busqueda, setBusqueda] = useState('');
  const [productoIdEnCurso, setProductoIdEnCurso] = useState<number | ''>('');
  const [cantidadEnCurso, setCantidadEnCurso] = useState('');
  const [guardandoPedido, setGuardandoPedido] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [avisoForm, setAvisoForm] = useState('');

  const [seleccionado, setSeleccionado] = useState<Pedido | null>(null);
  const [anulando, setAnulando] = useState<Pedido | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [errorAnular, setErrorAnular] = useState('');
  const [guardandoAnular, setGuardandoAnular] = useState(false);

  const [devoluciones, setDevoluciones] = useState<
    Record<number, { destino: 'stock' | 'merma'; motivo: MotivoMerma }>
  >({});
  const [guardandoDevolucion, setGuardandoDevolucion] = useState(false);
  const [errorDevolucion, setErrorDevolucion] = useState('');

  const [pedidoImprimir, setPedidoImprimir] = useState<Pedido | null>(null);
  const [firmaUrlImprimir, setFirmaUrlImprimir] = useState<string | null>(null);

  const productosFiltrados = useMemo(() => productosParaBuscador(productos, busqueda), [productos, busqueda]);

  async function cargarPedidos() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Pedido[]>('/api/pedidos-mayoristas');
      setPedidos(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los pedidos');
    } finally {
      setCargando(false);
    }
  }

  async function cargarClientes() {
    try {
      const data = await apiFetch<ClienteMayorista[]>('/api/clientes-mayoristas');
      setClientes(data.filter((c) => c.activo));
    } catch {
      setClientes([]);
    }
  }

  useEffect(() => {
    cargarClientes();
    apiFetch<Repartidor[]>('/api/usuarios')
      .then((data) => setRepartidores(data.filter((u) => u.rol === 'repartidor' && u.activo)))
      .catch(() => setRepartidores([]));
    apiFetch<Producto[]>('/api/productos')
      .then((data) => setProductos(data.filter((p) => p.activo)))
      .catch(() => setProductos([]));
    cargarPedidos();
  }, []);

  // Pide la firma como blob (el <img> no puede mandar el header
  // Authorization que pide /api/adjuntos/:id — mismo criterio que la foto del
  // ticket en Tablero → Compras) y recién ahí dispara la impresión, para no
  // imprimir el remito con la imagen todavía en blanco.
  useEffect(() => {
    if (!pedidoImprimir) return;
    let cancelado = false;
    let url: string | null = null;

    async function prepararEImprimir() {
      const idAdjunto = pedidoImprimir!.remito?.firma_adjunto_id;
      if (idAdjunto) {
        try {
          url = await apiFetchBlob(`/api/adjuntos/${idAdjunto}`);
          if (!cancelado) setFirmaUrlImprimir(url);
        } catch {
          if (!cancelado) setFirmaUrlImprimir(null);
        }
      } else {
        setFirmaUrlImprimir(null);
      }
      if (!cancelado) window.setTimeout(() => window.print(), 80);
    }
    prepararEImprimir();

    return () => {
      cancelado = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [pedidoImprimir]);

  async function crearClienteMayorista() {
    setErrorCliente('');
    if (!ncNombre.trim()) {
      setErrorCliente('El nombre es obligatorio');
      return;
    }
    const plazo = Number(ncPlazo);
    if (!Number.isFinite(plazo) || plazo < 0) {
      setErrorCliente('El plazo de pago tiene que ser un número igual o mayor a cero');
      return;
    }
    setGuardandoCliente(true);
    try {
      const nuevo = await apiFetch<ClienteMayorista>('/api/clientes-mayoristas', {
        method: 'POST',
        body: JSON.stringify({
          nombre: ncNombre.trim(),
          telefono: ncTelefono.trim() ? ncTelefono.trim() : null,
          categoria: ncCategoria,
          plazo_dias: plazo,
          contacto: ncContacto.trim() ? ncContacto.trim() : null,
        }),
      });
      await cargarClientes();
      setClienteId(nuevo.cliente_id);
      setMostrarNuevoCliente(false);
      setNcNombre('');
      setNcTelefono('');
      setNcCategoria('otro');
      setNcPlazo('30');
      setNcContacto('');
    } catch (err) {
      setErrorCliente(err instanceof ApiError ? err.message : 'No se pudo crear el cliente');
    } finally {
      setGuardandoCliente(false);
    }
  }

  function agregarRenglon() {
    setErrorForm('');
    if (productoIdEnCurso === '') {
      setErrorForm('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidadEnCurso);
    if (!cantidadEnCurso || !(cantidadNum > 0)) {
      setErrorForm('La cantidad tiene que ser mayor a cero');
      return;
    }
    const producto = productos.find((p) => p.id === productoIdEnCurso);
    if (!producto) return;
    if (renglones.some((r) => r.producto_id === producto.id)) {
      setErrorForm('Ese producto ya está en el pedido');
      return;
    }
    setRenglones((actual) => [
      ...actual,
      {
        producto_id: producto.id,
        producto_nombre: producto.nombre,
        unidad_venta: producto.unidad_venta,
        cantidad_pedida: cantidadEnCurso,
        precio_unitario: producto.precio_mayorista,
      },
    ]);
    setProductoIdEnCurso('');
    setCantidadEnCurso('');
    setBusqueda('');
  }

  function quitarRenglon(productoId: number) {
    setRenglones((actual) => actual.filter((r) => r.producto_id !== productoId));
  }

  function cambiarRenglon(productoId: number, campo: 'cantidad_pedida' | 'precio_unitario', valor: string) {
    setRenglones((actual) => actual.map((r) => (r.producto_id === productoId ? { ...r, [campo]: valor } : r)));
  }

  function limpiarFormPedido() {
    setClienteId('');
    setRepartidorId('');
    setFechaEntrega('');
    setRenglones([]);
  }

  async function armarPedido() {
    setErrorForm('');
    setAvisoForm('');
    if (clienteId === '') {
      setErrorForm('Elegí la institución');
      return;
    }
    if (repartidorId === '') {
      setErrorForm('Elegí el repartidor');
      return;
    }
    if (renglones.length === 0) {
      setErrorForm('Agregá al menos un renglón');
      return;
    }
    if (renglones.some((r) => !(Number(r.cantidad_pedida) > 0) || !(Number(r.precio_unitario) >= 0))) {
      setErrorForm('Revisá las cantidades y los precios de los renglones');
      return;
    }

    setGuardandoPedido(true);
    try {
      await apiFetch('/api/pedidos-mayoristas', {
        method: 'POST',
        body: JSON.stringify({
          cliente_id: clienteId,
          repartidor_id: repartidorId,
          fecha_entrega: fechaEntrega || null,
          renglones: renglones.map((r) => ({
            producto_id: r.producto_id,
            cantidad_pedida: Number(r.cantidad_pedida),
            precio_unitario: Number(r.precio_unitario),
          })),
        }),
      });
      setAvisoForm('Pedido armado');
      limpiarFormPedido();
      await cargarPedidos();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo armar el pedido');
    } finally {
      setGuardandoPedido(false);
    }
  }

  function abrirAnular(pedido: Pedido) {
    setAnulando(pedido);
    setMotivoAnulacion('');
    setErrorAnular('');
  }

  async function confirmarAnulacion() {
    if (!anulando) return;
    const motivo = motivoAnulacion.trim();
    if (!motivo) {
      setErrorAnular('Contá el motivo de la anulación');
      return;
    }
    setGuardandoAnular(true);
    try {
      await apiFetch(`/api/pedidos-mayoristas/${anulando.id}/anular`, {
        method: 'POST',
        body: JSON.stringify({ motivo }),
      });
      setAnulando(null);
      setSeleccionado(null);
      await cargarPedidos();
    } catch (err) {
      setErrorAnular(err instanceof ApiError ? err.message : 'No se pudo anular el pedido');
    } finally {
      setGuardandoAnular(false);
    }
  }

  async function resolverDevolucion(renglon: Renglon) {
    if (!seleccionado) return;
    setErrorDevolucion('');
    const elegido = devoluciones[renglon.id] ?? { destino: 'stock' as const, motivo: 'vino_mal' as const };
    setGuardandoDevolucion(true);
    try {
      const actualizado = await apiFetch<Pedido>(`/api/pedidos-mayoristas/${seleccionado.id}/devolucion`, {
        method: 'PUT',
        body: JSON.stringify({
          renglones: [
            {
              id: renglon.id,
              destino: elegido.destino,
              motivo: elegido.destino === 'merma' ? elegido.motivo : undefined,
            },
          ],
        }),
      });
      setSeleccionado(actualizado);
      await cargarPedidos();
    } catch (err) {
      setErrorDevolucion(err instanceof ApiError ? err.message : 'No se pudo resolver la devolución');
    } finally {
      setGuardandoDevolucion(false);
    }
  }

  const pendientes = pedidos.filter((p) => !p.anulado && (p.estado === 'pedido' || p.estado === 'en_ruta'));
  const historial = pedidos.filter((p) => p.anulado || p.estado === 'entregado' || p.estado === 'facturado');

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Pedidos mayoristas</h1>
      </div>

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Armar pedido</h2>
        <div className="form-panel" style={{ gap: 12 }}>
          <label style={{ color: 'var(--dtinta)' }}>
            Institución
            <Selector
              value={clienteId}
              onChange={(e) => setClienteId(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">Elegí una institución…</option>
              {clientes.map((c) => (
                <option key={c.cliente_id} value={c.cliente_id}>
                  {c.nombre} {c.categoria ? `(${ETIQUETA_CATEGORIA[c.categoria]})` : ''}
                </option>
              ))}
            </Selector>
          </label>
          <button
            type="button"
            className="btn btn-secundario"
            onClick={() => setMostrarNuevoCliente((actual) => !actual)}
          >
            {mostrarNuevoCliente ? 'Cancelar nuevo cliente' : '+ Nueva institución'}
          </button>

          {mostrarNuevoCliente && (
            <div className="form-panel form-panel--dos-columnas" style={{ background: 'rgba(255,255,255,0.05)', padding: 12, borderRadius: 12 }}>
              <label style={{ color: 'var(--dtinta)' }}>
                Nombre
                <input className="input-oscuro" value={ncNombre} onChange={(e) => setNcNombre(e.target.value)} />
              </label>
              <label style={{ color: 'var(--dtinta)' }}>
                Teléfono (opcional)
                <input className="input-oscuro" value={ncTelefono} onChange={(e) => setNcTelefono(e.target.value)} />
              </label>
              <label style={{ color: 'var(--dtinta)' }}>
                Categoría
                <Selector
                  value={ncCategoria}
                  onChange={(e) => setNcCategoria(e.target.value as Categoria)}
                >
                  {Object.entries(ETIQUETA_CATEGORIA).map(([valor, etiqueta]) => (
                    <option key={valor} value={valor}>
                      {etiqueta}
                    </option>
                  ))}
                </Selector>
              </label>
              <label style={{ color: 'var(--dtinta)' }}>
                Plazo de pago (días)
                <input
                  className="input-oscuro"
                  type="number"
                  min="0"
                  value={ncPlazo}
                  onChange={(e) => setNcPlazo(e.target.value)}
                />
              </label>
              <label className="form-panel__ancho" style={{ color: 'var(--dtinta)' }}>
                Contacto (opcional)
                <input className="input-oscuro" value={ncContacto} onChange={(e) => setNcContacto(e.target.value)} />
              </label>
              {errorCliente && <p className="texto-error">{errorCliente}</p>}
              <button
                type="button"
                className="btn btn-principal form-panel__ancho"
                onClick={crearClienteMayorista}
                disabled={guardandoCliente}
              >
                {guardandoCliente ? 'Creando…' : 'Crear institución'}
              </button>
            </div>
          )}

          <label style={{ color: 'var(--dtinta)' }}>
            Repartidor
            <Selector
              value={repartidorId}
              onChange={(e) => setRepartidorId(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">Elegí un repartidor…</option>
              {repartidores.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nombre}
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Fecha de entrega (opcional)
            <input
              className="input-oscuro"
              type="date"
              value={fechaEntrega}
              onChange={(e) => setFechaEntrega(e.target.value)}
            />
          </label>

          <label style={{ color: 'var(--dtinta)' }}>
            Producto
            <input
              className="input-oscuro"
              type="text"
              placeholder="Buscar producto…"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
            <Selector
              style={{ marginTop: 8 }}
              value={productoIdEnCurso}
              onChange={(e) => setProductoIdEnCurso(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">Elegí un producto…</option>
              {productosFiltrados.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre} (por {p.unidad_venta})
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Cantidad
            <input
              className="input-oscuro"
              type="number"
              step="0.01"
              min="0.01"
              value={cantidadEnCurso}
              onChange={(e) => setCantidadEnCurso(e.target.value)}
            />
          </label>
          <button type="button" className="btn btn-principal" onClick={agregarRenglon}>
            Agregar renglón
          </button>

          {renglones.length > 0 && (
            <div className="tabla-scroll">
              <table className="tabla-numeros">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Cantidad</th>
                    <th>Precio mayorista</th>
                    <th>Subtotal</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {renglones.map((r) => (
                    <tr key={r.producto_id}>
                      <td>
                        {r.producto_nombre} <small>({r.unidad_venta})</small>
                      </td>
                      <td>
                        <input
                          className="input-celda"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={r.cantidad_pedida}
                          onChange={(e) => cambiarRenglon(r.producto_id, 'cantidad_pedida', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          className="input-celda"
                          type="number"
                          step="0.01"
                          min="0"
                          value={r.precio_unitario}
                          onChange={(e) => cambiarRenglon(r.producto_id, 'precio_unitario', e.target.value)}
                        />
                      </td>
                      <td className="celda-precio">
                        {formatearPesos(Number(r.cantidad_pedida || 0) * Number(r.precio_unitario || 0))}
                      </td>
                      <td className="tabla__acciones">
                        <button type="button" className="btn btn-anular" onClick={() => quitarRenglon(r.producto_id)}>
                          Quitar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {errorForm && <p className="texto-error">{errorForm}</p>}
          {avisoForm && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoForm}</p>}
          <button type="button" className="btn btn-principal" onClick={armarPedido} disabled={guardandoPedido}>
            {guardandoPedido ? 'Guardando…' : 'Armar pedido'}
          </button>
        </div>
      </div>

      <div className="seccion__cabecera" style={{ marginTop: 28 }}>
        <h1>Pedidos en curso</h1>
      </div>
      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="compras-lista">
            {pendientes.length === 0 && <p className="compra__sin-datos">No hay pedidos en curso.</p>}
            {pendientes.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`compras-lista__item${seleccionado?.id === p.id ? ' compras-lista__item--activo' : ''}`}
                onClick={() => setSeleccionado(p)}
              >
                <span className="compras-lista__info">
                  <strong>{p.cliente_nombre}</strong>
                  <span>
                    {p.numero} · repartidor: {p.repartidor_nombre}
                  </span>
                </span>
                <span className={`badge-estado badge-estado--${p.estado === 'pedido' ? 'pendiente' : 'en_reparto'}`}>
                  {ETIQUETA_ESTADO[p.estado]}
                </span>
              </button>
            ))}
          </div>

          <div className="seccion__cabecera" style={{ marginTop: 28 }}>
            <h1>Historial</h1>
          </div>
          <div className="tabla-scroll">
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Número</th>
                  <th>Institución</th>
                  <th>Repartidor</th>
                  <th>Total</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {historial.map((p) => (
                  <tr key={p.id}>
                    <td>{p.numero}</td>
                    <td>{p.cliente_nombre}</td>
                    <td>{p.repartidor_nombre}</td>
                    <td className="celda-precio">{p.total != null ? formatearPesos(p.total) : '—'}</td>
                    <td>
                      <span className={`badge-estado badge-estado--${p.anulado ? 'anulada' : 'entregado'}`}>
                        {p.anulado ? ETIQUETA_ESTADO.anulada : ETIQUETA_ESTADO[p.estado]}
                      </span>
                    </td>
                    <td className="tabla__acciones">
                      <button type="button" className="btn btn-secundario" onClick={() => setSeleccionado(p)}>
                        Ver
                      </button>
                    </td>
                  </tr>
                ))}
                {historial.length === 0 && (
                  <tr>
                    <td colSpan={6}>Todavía no hay pedidos entregados o anulados.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {seleccionado && (
        <div className="compras-detalle" style={{ marginTop: 16 }}>
          <div className="compras-detalle__renglones">
            <h2>
              {seleccionado.cliente_nombre} <small>({seleccionado.numero})</small>
            </h2>
            <p>
              Repartidor: {seleccionado.repartidor_nombre} · Estado:{' '}
              <span className={`badge-estado badge-estado--${seleccionado.anulado ? 'anulada' : 'entregado'}`}>
                {seleccionado.anulado ? ETIQUETA_ESTADO.anulada : ETIQUETA_ESTADO[seleccionado.estado]}
              </span>
            </p>
            {seleccionado.anulado && seleccionado.motivo_anulacion && (
              <p className="texto-error">Anulado: {seleccionado.motivo_anulacion}</p>
            )}

            <div className="tabla-scroll">
              <table className="tabla-numeros">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Pedido</th>
                    <th>Entregado</th>
                    <th>Precio</th>
                    <th>Devolución</th>
                  </tr>
                </thead>
                <tbody>
                  {seleccionado.renglones.map((r) => {
                    const diferencia = Number(r.cantidad_pedida) - Number(r.cantidad_entregada ?? 0);
                    const hayDevolucion =
                      seleccionado.estado === 'entregado' && diferencia > 0 && !r.devolucion_resuelta;
                    const valor = devoluciones[r.id] ?? { destino: 'stock' as const, motivo: 'vino_mal' as const };
                    return (
                      <tr key={r.id}>
                        <td>{r.producto_nombre}</td>
                        <td>
                          {formatoNumero(r.cantidad_pedida)} {r.unidad_venta}
                        </td>
                        <td>
                          {r.cantidad_entregada != null
                            ? `${formatoNumero(r.cantidad_entregada)} ${r.unidad_venta}`
                            : '—'}
                        </td>
                        <td className="celda-precio">{formatearPesos(r.precio_unitario)}</td>
                        <td>
                          {!hayDevolucion && r.devolucion_resuelta && (
                            <span className="badge-estado badge-estado--confirmada">
                              {r.devolucion_destino === 'stock' ? 'Volvió a stock' : 'Merma'}
                            </span>
                          )}
                          {!hayDevolucion && !r.devolucion_resuelta && diferencia <= 0 && '—'}
                          {hayDevolucion && (
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                              <span>
                                Faltan {formatoNumero(diferencia)} {r.unidad_venta}
                              </span>
                              <Selector
                                value={valor.destino}
                                onChange={(e) =>
                                  setDevoluciones((actual) => ({
                                    ...actual,
                                    [r.id]: { ...valor, destino: e.target.value as 'stock' | 'merma' },
                                  }))
                                }
                              >
                                <option value="stock">Vuelve a stock</option>
                                <option value="merma">Es merma</option>
                              </Selector>
                              {valor.destino === 'merma' && (
                                <Selector
                                  value={valor.motivo}
                                  onChange={(e) =>
                                    setDevoluciones((actual) => ({
                                      ...actual,
                                      [r.id]: { ...valor, motivo: e.target.value as MotivoMerma },
                                    }))
                                  }
                                >
                                  {Object.entries(ETIQUETA_MOTIVO_MERMA).map(([v, e]) => (
                                    <option key={v} value={v}>
                                      {e}
                                    </option>
                                  ))}
                                </Selector>
                              )}
                              <button
                                type="button"
                                className="btn btn-secundario"
                                onClick={() => resolverDevolucion(r)}
                                disabled={guardandoDevolucion}
                              >
                                Resolver
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {errorDevolucion && <p className="texto-error">{errorDevolucion}</p>}

            {seleccionado.remito && (
              <p>
                Remito {seleccionado.remito.numero} · recibió: {seleccionado.remito.recibido_por_nombre} ·{' '}
                {formatoFecha(seleccionado.remito.fecha_hora)}
              </p>
            )}

            <div className="compras-detalle__acciones">
              {seleccionado.remito && (
                <button type="button" className="btn btn-secundario" onClick={() => setPedidoImprimir(seleccionado)}>
                  Imprimir remito
                </button>
              )}
              {!seleccionado.anulado && seleccionado.estado !== 'facturado' && (
                <button type="button" className="btn btn-anular" onClick={() => abrirAnular(seleccionado)}>
                  Anular
                </button>
              )}
              <button type="button" className="btn btn-secundario" onClick={() => setSeleccionado(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {anulando && (
        <Modal titulo="Anular pedido mayorista" onCerrar={() => setAnulando(null)}>
          <div className="form-panel">
            <label>
              Motivo de la anulación
              <input
                value={motivoAnulacion}
                onChange={(e) => setMotivoAnulacion(e.target.value)}
                placeholder="Por qué se anula…"
                autoFocus
              />
            </label>
            {errorAnular && <p className="texto-error">{errorAnular}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setAnulando(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-anular"
                onClick={confirmarAnulacion}
                disabled={guardandoAnular}
              >
                {guardandoAnular ? 'Anulando…' : 'Confirmar anulación'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Remito imprimible: mismo mecanismo que el ticket de venta (S7) y la
          lista de precios (R4) — oculto en pantalla, visible solo al imprimir. */}
      {pedidoImprimir && pedidoImprimir.remito && (
        <div className="remito-imprimir">
          <div className="remito-imprimir__cabecera">
            <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="remito-imprimir__logo" />
            <h2>Remito {pedidoImprimir.remito.numero}</h2>
            <p>
              Pedido {pedidoImprimir.numero} · {formatoFecha(pedidoImprimir.remito.fecha_hora)}
            </p>
            <p>Institución: {pedidoImprimir.cliente_nombre}</p>
            <p>Repartidor: {pedidoImprimir.repartidor_nombre}</p>
            <p>Recibió: {pedidoImprimir.remito.recibido_por_nombre}</p>
          </div>
          <table>
            <thead>
              <tr>
                <th>Producto</th>
                <th>Entregado</th>
                <th>Precio</th>
              </tr>
            </thead>
            <tbody>
              {pedidoImprimir.renglones.map((r) => (
                <tr key={r.id}>
                  <td>{r.producto_nombre}</td>
                  <td>
                    {formatoNumero(r.cantidad_entregada ?? 0)} {r.unidad_venta}
                  </td>
                  <td className="celda-precio">{formatearPesos(r.precio_unitario)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {firmaUrlImprimir && (
            <div className="remito-imprimir__firma">
              <img src={firmaUrlImprimir} alt="Firma" />
              <span>Firma de quien recibió</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
