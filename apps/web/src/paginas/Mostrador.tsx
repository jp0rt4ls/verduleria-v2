import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { BarraSuperior } from '../componentes/BarraSuperior';
import { Modal } from '../componentes/Modal';
import { PreciosHoy } from '../componentes/PreciosHoy';
import { SeTira } from '../componentes/SeTira';
import { useAuth } from '../auth/AuthContext';
import { COLOR_ROL } from '../auth/roles';
import { SueloClaro } from '../layouts/SueloClaro';
import { formatoFecha, formatoNumero, formatearPesos } from '../utilidades/formato';
import { productosParaBuscador } from '../utilidades/productos';

interface Producto {
  id: number;
  nombre: string;
  unidad_venta: string;
  precio_minorista: string;
  // V1: solo las usa el Mayorista, para el costo/kg y el margen en vivo —
  // la API las manda para cualquier rol de LECTURA_ROLES, pero la Vendedora
  // nunca las lee ni las muestra en ninguna pantalla.
  precio_costo?: string;
  factor_conversion?: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface Cliente {
  id: number;
  nombre: string;
  telefono: string | null;
  activo: boolean;
}

// V1: motivo obligatorio cuando el Mayorista cambia el precio de un renglón
// respecto del precio de lista.
type MotivoPrecio = 'se_pasa' | 'volumen_mayorista' | 'otro';

const MOTIVOS_PRECIO: { valor: MotivoPrecio; etiqueta: string }[] = [
  { valor: 'se_pasa', etiqueta: 'Se está por pasar' },
  { valor: 'volumen_mayorista', etiqueta: 'Volumen mayorista' },
  { valor: 'otro', etiqueta: 'Otro' },
];

interface RenglonVenta {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: number;
  precio_unitario: number;
  // V1: solo se completan para el Mayorista (para la Vendedora, precio_lista
  // siempre es igual a precio_unitario y el resto queda undefined).
  precio_lista: number;
  costo_unitario: number | null;
  motivo_precio: MotivoPrecio | null;
  motivo_texto: string | null;
}

type MedioPago = 'efectivo' | 'transferencia' | 'tarjeta' | 'qr';

const MEDIOS_PAGO: { valor: MedioPago; etiqueta: string }[] = [
  { valor: 'efectivo', etiqueta: 'Efectivo' },
  { valor: 'transferencia', etiqueta: 'Transferencia' },
  { valor: 'tarjeta', etiqueta: 'Tarjeta' },
  { valor: 'qr', etiqueta: 'QR' },
];

const ETIQUETA_MEDIO_PAGO: Record<string, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  qr: 'QR',
};

interface RenglonVentaGuardada {
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  precio_unitario: string;
}

interface Venta {
  id: number;
  numero: string;
  fecha: string;
  fecha_hora: string;
  sucursal_nombre: string;
  vendedora_nombre: string;
  cliente_nombre: string | null;
  cliente_telefono: string | null;
  medio_pago: string;
  total: string;
  anulado: boolean;
  motivo_anulacion: string | null;
  renglones: RenglonVentaGuardada[];
}

// Cierre de caja (S7) -----------------------------------------------------

interface CierreVendedora {
  id: number;
  fecha: string;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  esperado_por_medio: Record<string, string>;
  confirmado_por_nombre: string | null;
  creado_en: string;
}

interface ResumenVendedora {
  fecha: string;
  esperado_por_medio: Record<string, number>;
  cierre: CierreVendedora | null;
  // F3 [#11]/[#41]: conteos anteriores de hoy, si ya se corrigió alguna vez
  // (antes de que la Encargada confirme) — nunca se pierde ninguno.
  historial_anterior: CierreVendedora[];
}

// "Elegir cliente" tiene tres resultados posibles: todavía sin decidir
// (null), uno de la tabla clientes, o explícitamente "sin cliente" (venta
// anónima) — los tres que pide el paquete.
type ClienteElegido = { id: number; nombre: string; telefono: string | null } | 'sin_cliente' | null;

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function Mostrador() {
  const { usuario } = useAuth();
  // V1: única diferencia de toda la pantalla — el resto (buscador de
  // clientes, buscador de productos, medio de pago, cierre de caja) es
  // idéntico al S6 de la Vendedora. F7 · Punto 1: el mayorista ya no es un
  // rol, es el permiso `puede_vender_mayorista` del usuario logueado, y
  // `paneles_venta` decide qué pestañas ve acá: con 'ambos' arranca en
  // Minorista y puede cambiar a Mayorista; con 'mayorista' solo ve esa
  // (sin pestañas); con 'minorista' (default) nunca ve el modo mayorista,
  // tenga o no el permiso prendido.
  const puedeVenderMayorista = usuario?.puede_vender_mayorista === true;
  const panelesVenta = usuario?.paneles_venta ?? 'minorista';
  const mostrarPestanasVenta = puedeVenderMayorista && panelesVenta === 'ambos';
  const [panelVentaActivo, setPanelVentaActivo] = useState<'minorista' | 'mayorista'>(
    puedeVenderMayorista && panelesVenta === 'mayorista' ? 'mayorista' : 'minorista'
  );
  // Modo mayorista efectivo de la pantalla en este momento: si hay pestañas,
  // depende de cuál está activa; si no, depende directo de `paneles_venta`.
  const esMayorista =
    puedeVenderMayorista &&
    (mostrarPestanasVenta ? panelVentaActivo === 'mayorista' : panelesVenta === 'mayorista');

  const [fecha, setFecha] = useState(hoyISO());

  const [productos, setProductos] = useState<Producto[]>([]);
  const [cargandoProductos, setCargandoProductos] = useState(true);

  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [clienteElegido, setClienteElegido] = useState<ClienteElegido>(null);
  const [busquedaCliente, setBusquedaCliente] = useState('');
  const [mostrarNuevoCliente, setMostrarNuevoCliente] = useState(false);
  const [nombreNuevoCliente, setNombreNuevoCliente] = useState('');
  const [telefonoNuevoCliente, setTelefonoNuevoCliente] = useState('');
  const [guardandoCliente, setGuardandoCliente] = useState(false);
  const [errorCliente, setErrorCliente] = useState('');

  const [busquedaProducto, setBusquedaProducto] = useState('');
  const [productoIdEnCurso, setProductoIdEnCurso] = useState<number | null>(null);
  const [cantidad, setCantidad] = useState('');
  const [renglones, setRenglones] = useState<RenglonVenta[]>([]);
  const [medioPago, setMedioPago] = useState<MedioPago | null>(null);

  // V1: precio editable y motivo del renglón en curso (solo Mayorista).
  const [precioEditado, setPrecioEditado] = useState('');
  const [motivoPrecio, setMotivoPrecio] = useState<MotivoPrecio | null>(null);
  const [motivoTexto, setMotivoTexto] = useState('');

  const [guardando, setGuardando] = useState(false);
  const [errorVenta, setErrorVenta] = useState('');
  const [avisoVenta, setAvisoVenta] = useState('');

  const [ventasHoy, setVentasHoy] = useState<Venta[]>([]);
  const [cargandoVentas, setCargandoVentas] = useState(true);

  const [ventaAnular, setVentaAnular] = useState<Venta | null>(null);
  const [motivoAnular, setMotivoAnular] = useState('');
  const [pinAnular, setPinAnular] = useState('');
  const [guardandoAnular, setGuardandoAnular] = useState(false);
  const [errorAnular, setErrorAnular] = useState('');

  // Ticket imprimible (S7, pendiente de S6): "Ticket" en una venta de la
  // lista arma el bloque oculto .ticket-imprimir con esa venta y dispara
  // window.print(); un pequeño delay le da tiempo al DOM a pintarlo antes.
  const [ventaTicket, setVentaTicket] = useState<Venta | null>(null);

  useEffect(() => {
    if (!ventaTicket) return;
    const id = window.setTimeout(() => window.print(), 80);
    return () => window.clearTimeout(id);
  }, [ventaTicket]);

  // Cierre de caja (S7) ---------------------------------------------------
  const [resumenCierre, setResumenCierre] = useState<ResumenVendedora | null>(null);
  const [cargandoCierre, setCargandoCierre] = useState(true);
  const [contadoEfectivo, setContadoEfectivo] = useState('');
  const [observacionesCierre, setObservacionesCierre] = useState('');
  const [guardandoCierre, setGuardandoCierre] = useState(false);
  const [errorCierre, setErrorCierre] = useState('');

  async function cargarResumenCierre() {
    setCargandoCierre(true);
    try {
      const data = await apiFetch<ResumenVendedora>('/api/cierres-caja/resumen-vendedora');
      setResumenCierre(data);
    } catch {
      setResumenCierre(null);
    } finally {
      setCargandoCierre(false);
    }
  }

  async function cargarProductos() {
    setCargandoProductos(true);
    try {
      const data = await apiFetch<Producto[]>('/api/productos');
      setProductos(data.filter((p) => p.activo));
    } catch {
      setProductos([]);
    } finally {
      setCargandoProductos(false);
    }
  }

  async function cargarClientes() {
    try {
      const data = await apiFetch<Cliente[]>('/api/clientes');
      setClientes(data.filter((c) => c.activo));
    } catch {
      setClientes([]);
    }
  }

  async function cargarVentasHoy() {
    setCargandoVentas(true);
    try {
      const data = await apiFetch<Venta[]>('/api/ventas');
      setVentasHoy(data);
    } catch {
      setVentasHoy([]);
    } finally {
      setCargandoVentas(false);
    }
  }

  useEffect(() => {
    cargarProductos();
    cargarClientes();
    cargarVentasHoy();
    cargarResumenCierre();
  }, []);

  async function cerrarCaja() {
    setErrorCierre('');
    const contadoNum = Number(contadoEfectivo);
    if (contadoEfectivo.trim() === '' || !Number.isFinite(contadoNum) || contadoNum < 0) {
      setErrorCierre('Contá el efectivo antes de cerrar');
      return;
    }
    setGuardandoCierre(true);
    try {
      await apiFetch('/api/cierres-caja', {
        method: 'POST',
        body: JSON.stringify({
          contado_efectivo: contadoNum,
          observaciones: observacionesCierre.trim() ? observacionesCierre.trim() : undefined,
        }),
      });
      setContadoEfectivo('');
      setObservacionesCierre('');
      await cargarResumenCierre();
    } catch (err) {
      setErrorCierre(err instanceof ApiError ? err.message : 'No se pudo cerrar la caja');
    } finally {
      setGuardandoCierre(false);
    }
  }

  // F7: un producto sin precio cargado no se puede vender — si se ofreciera,
  // saldría a $ 0 y el aviso de "bajo costo" perdería sentido. Se esconde de la
  // grilla de venta; sigue existiendo en Productos, para que el administrador lo complete.
  const productosVendibles = useMemo(
    () => productos.filter((p) => Number(p.precio_minorista) > 0),
    [productos]
  );
  const productosSinPrecio = productos.length - productosVendibles.length;
  const productosFiltrados = useMemo(
    () => productosParaBuscador(productosVendibles, busquedaProducto),
    [productosVendibles, busquedaProducto]
  );
  const productoEnCurso = productos.find((p) => p.id === productoIdEnCurso) ?? null;

  // V1: al elegir un producto, el Mayorista arranca con el precio de lista
  // sugerido (editable de ahí en más) y el motivo se reinicia.
  useEffect(() => {
    if (!esMayorista) return;
    setPrecioEditado(productoEnCurso ? productoEnCurso.precio_minorista : '');
    setMotivoPrecio(null);
    setMotivoTexto('');
  }, [productoIdEnCurso, esMayorista]);

  const precioListaEnCurso = productoEnCurso ? Number(productoEnCurso.precio_minorista) : 0;
  const precioAplicadoEnCurso =
    esMayorista && precioEditado.trim() !== '' && Number.isFinite(Number(precioEditado))
      ? Number(precioEditado)
      : precioListaEnCurso;
  const costoUnitarioEnCurso = useMemo(() => {
    if (!productoEnCurso || productoEnCurso.precio_costo == null || productoEnCurso.factor_conversion == null) {
      return null;
    }
    const factor = Number(productoEnCurso.factor_conversion);
    return factor > 0 ? Number(productoEnCurso.precio_costo) / factor : null;
  }, [productoEnCurso]);
  const cantidadEnCurso = Number(cantidad) || 0;
  const margenEnVivo = costoUnitarioEnCurso != null ? precioAplicadoEnCurso - costoUnitarioEnCurso : null;
  const margenPctEnVivo =
    margenEnVivo != null && precioAplicadoEnCurso > 0 ? (margenEnVivo / precioAplicadoEnCurso) * 100 : null;
  const bajoCostoEnCurso = esMayorista && costoUnitarioEnCurso != null && precioAplicadoEnCurso < costoUnitarioEnCurso;
  const perdidaRenglonEnCurso = bajoCostoEnCurso && costoUnitarioEnCurso != null
    ? (costoUnitarioEnCurso - precioAplicadoEnCurso) * cantidadEnCurso
    : 0;
  // Centavos, para no pedir motivo por un redondeo de punto flotante.
  const difierePrecioEnCurso = esMayorista && Math.round((precioAplicadoEnCurso - precioListaEnCurso) * 100) !== 0;

  const hayRenglonBajoCosto = useMemo(
    () => renglones.some((r) => r.costo_unitario != null && r.precio_unitario < r.costo_unitario),
    [renglones]
  );

  const clientesFiltrados = useMemo(() => {
    const texto = busquedaCliente.trim().toLowerCase();
    if (!texto) return [];
    return clientes
      .filter((c) => c.nombre.toLowerCase().includes(texto) || (c.telefono ?? '').includes(texto))
      .slice(0, 10);
  }, [clientes, busquedaCliente]);

  const total = useMemo(
    () => renglones.reduce((acc, r) => acc + r.cantidad * r.precio_unitario, 0),
    [renglones]
  );

  function elegirCliente(c: Cliente) {
    setClienteElegido({ id: c.id, nombre: c.nombre, telefono: c.telefono });
    setBusquedaCliente('');
  }

  function cambiarCliente() {
    setClienteElegido(null);
    setBusquedaCliente('');
  }

  async function crearClienteRapido() {
    const nombre = nombreNuevoCliente.trim();
    const telefono = telefonoNuevoCliente.trim();
    if (!nombre) {
      setErrorCliente('Poné el nombre');
      return;
    }
    if (!telefono) {
      setErrorCliente('Poné el teléfono');
      return;
    }
    setGuardandoCliente(true);
    setErrorCliente('');
    try {
      const nuevo = await apiFetch<Cliente>('/api/clientes', {
        method: 'POST',
        body: JSON.stringify({ nombre, telefono }),
      });
      setClientes((actual) => [...actual, nuevo]);
      setClienteElegido({ id: nuevo.id, nombre: nuevo.nombre, telefono: nuevo.telefono });
      setMostrarNuevoCliente(false);
      setNombreNuevoCliente('');
      setTelefonoNuevoCliente('');
    } catch (err) {
      setErrorCliente(err instanceof ApiError ? err.message : 'No se pudo crear el cliente');
    } finally {
      setGuardandoCliente(false);
    }
  }

  function agregarRenglon() {
    setErrorVenta('');
    if (!productoEnCurso) {
      setErrorVenta('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidad);
    if (!cantidad || !(cantidadNum > 0)) {
      setErrorVenta('La cantidad tiene que ser mayor a cero');
      return;
    }
    let precioUnitario = Number(productoEnCurso.precio_minorista);
    let motivoAGuardar: MotivoPrecio | null = null;
    let motivoTextoAGuardar: string | null = null;
    if (esMayorista) {
      const precioNum = Number(precioEditado);
      if (!precioEditado.trim() || !(precioNum > 0)) {
        setErrorVenta('El precio tiene que ser mayor a cero');
        return;
      }
      precioUnitario = precioNum;
      if (difierePrecioEnCurso) {
        if (!motivoPrecio) {
          setErrorVenta('Elegí un motivo: el precio de este renglón es distinto al de lista');
          return;
        }
        if (motivoPrecio === 'otro' && motivoTexto.trim().length < 3) {
          setErrorVenta('Contá en al menos 3 caracteres cuál es el motivo');
          return;
        }
        motivoAGuardar = motivoPrecio;
        motivoTextoAGuardar = motivoPrecio === 'otro' ? motivoTexto.trim() : null;
      }
    }
    setRenglones((actual) => [
      ...actual,
      {
        producto_id: productoEnCurso.id,
        producto_nombre: productoEnCurso.nombre,
        unidad_venta: productoEnCurso.unidad_venta,
        cantidad: cantidadNum,
        precio_unitario: precioUnitario,
        precio_lista: Number(productoEnCurso.precio_minorista),
        costo_unitario: esMayorista ? costoUnitarioEnCurso : null,
        motivo_precio: motivoAGuardar,
        motivo_texto: motivoTextoAGuardar,
      },
    ]);
    setProductoIdEnCurso(null);
    setCantidad('');
    setBusquedaProducto('');
    setPrecioEditado('');
    setMotivoPrecio(null);
    setMotivoTexto('');
  }

  function quitarRenglon(indice: number) {
    setRenglones((actual) => actual.filter((_, i) => i !== indice));
  }

  function limpiarVenta() {
    setRenglones([]);
    setMedioPago(null);
    setClienteElegido(null);
    setBusquedaCliente('');
    setFecha(hoyISO());
    setPrecioEditado('');
    setMotivoPrecio(null);
    setMotivoTexto('');
  }

  // F7 · Punto 1: cambiar de pestaña Minorista/Mayorista es, en la práctica,
  // empezar una venta nueva — los renglones ya agregados dependen del modo
  // en que se cargaron (precio editable, costo, motivo), así que no se
  // arrastran de una pestaña a la otra.
  function cambiarPanelVenta(panel: 'minorista' | 'mayorista') {
    if (panel === panelVentaActivo) return;
    setPanelVentaActivo(panel);
    limpiarVenta();
    setProductoIdEnCurso(null);
    setCantidad('');
    setBusquedaProducto('');
  }

  const motivoDeshabilitado = renglones.length === 0
    ? 'Agregá al menos un renglón'
    : !medioPago
    ? 'Elegí el medio de pago'
    : '';

  async function confirmarVenta() {
    setErrorVenta('');
    setAvisoVenta('');
    if (motivoDeshabilitado) {
      setErrorVenta(motivoDeshabilitado);
      return;
    }
    setGuardando(true);
    try {
      const nueva = await apiFetch<{ numero: string }>('/api/ventas', {
        method: 'POST',
        body: JSON.stringify({
          fecha,
          cliente_id: clienteElegido && clienteElegido !== 'sin_cliente' ? clienteElegido.id : null,
          medio_pago: medioPago,
          renglones: renglones.map((r) =>
            esMayorista
              ? {
                  producto_id: r.producto_id,
                  cantidad: r.cantidad,
                  precio_unitario: r.precio_unitario,
                  motivo_precio: r.motivo_precio ?? undefined,
                  motivo_texto: r.motivo_texto ?? undefined,
                }
              : { producto_id: r.producto_id, cantidad: r.cantidad }
          ),
        }),
      });
      setAvisoVenta(`Venta ${nueva.numero} confirmada`);
      limpiarVenta();
      await cargarVentasHoy();
    } catch (err) {
      setErrorVenta(err instanceof ApiError ? err.message : 'No se pudo confirmar la venta');
    } finally {
      setGuardando(false);
    }
  }

  function abrirAnular(v: Venta) {
    setVentaAnular(v);
    setMotivoAnular('');
    setPinAnular('');
    setErrorAnular('');
  }

  // F7 · Punto 2: Casa Central (depósito o Mostrador) no tiene Encargada
  // arriba — ahí anula con la contraseña de un Dueño o Admin, no con PIN de
  // Encargada. La API decide la autorización real contra la base (si hay o
  // no una Encargada activa en esa sucursal); esto solo elige qué mostrarle
  // a la Vendedora para que sepa a quién pedirle la contraseña.
  const anulaConAdminODueno = ventaAnular?.sucursal_nombre.startsWith('Casa Central') ?? false;

  async function confirmarAnulacion() {
    if (!ventaAnular) return;
    if (!motivoAnular.trim()) {
      setErrorAnular('Contá el motivo de la anulación');
      return;
    }
    if (!pinAnular.trim()) {
      setErrorAnular(anulaConAdminODueno ? 'Falta la contraseña de Admin o Dueño' : 'Falta el PIN de la Encargada');
      return;
    }
    setErrorAnular('');
    setGuardandoAnular(true);
    try {
      await apiFetch(`/api/ventas/${ventaAnular.id}/anular`, {
        method: 'POST',
        body: JSON.stringify({ motivo: motivoAnular.trim(), pin: pinAnular }),
      });
      setVentaAnular(null);
      await cargarVentasHoy();
    } catch (err) {
      setErrorAnular(err instanceof ApiError ? err.message : 'No se pudo anular la venta');
    } finally {
      setGuardandoAnular(false);
    }
  }

  if (!usuario) return null;

  return (
    <SueloClaro>
      <BarraSuperior titulo="Mostrador" />
      <main className="contenido">
        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <div className="seccion__cabecera" style={{ marginBottom: 4 }}>
            <h2 style={{ margin: 0 }}>Venta</h2>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
              Fecha
              <input
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                className="input-celda"
                style={{ minWidth: 168 }}
              />
            </label>
          </div>

          {mostrarPestanasVenta && (
            <div className="form-panel__acciones" style={{ justifyContent: 'flex-start', marginBottom: 12 }}>
              <button
                type="button"
                className={`btn ${panelVentaActivo === 'minorista' ? 'btn-principal' : 'btn-secundario'}`}
                onClick={() => cambiarPanelVenta('minorista')}
              >
                Minorista
              </button>
              <button
                type="button"
                className={`btn ${panelVentaActivo === 'mayorista' ? 'btn-principal' : 'btn-secundario'}`}
                onClick={() => cambiarPanelVenta('mayorista')}
              >
                Mayorista
              </button>
            </div>
          )}

          <span className="compra__etiqueta" style={{ marginTop: 0 }}>
            Cliente
          </span>
          {clienteElegido ? (
            <div className="merma-fila">
              <div className="merma-fila__info">
                <strong>
                  {clienteElegido === 'sin_cliente'
                    ? 'Sin cliente'
                    : clienteElegido.nombre}
                </strong>
                {clienteElegido !== 'sin_cliente' && clienteElegido.telefono && (
                  <span>{clienteElegido.telefono}</span>
                )}
              </div>
              <button type="button" className="btn btn-secundario" onClick={cambiarCliente}>
                Cambiar
              </button>
            </div>
          ) : (
            <>
              <input
                className="compra__buscador"
                type="text"
                placeholder="Buscar por nombre o teléfono…"
                value={busquedaCliente}
                onChange={(e) => setBusquedaCliente(e.target.value)}
                autoFocus
              />
              {busquedaCliente.trim() !== '' && (
                <div className="compra__productos">
                  {clientesFiltrados.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="compra__producto-btn"
                      onClick={() => elegirCliente(c)}
                    >
                      {c.nombre}
                      <small>{c.telefono ?? 'sin teléfono'}</small>
                    </button>
                  ))}
                  {clientesFiltrados.length === 0 && (
                    <p className="compra__sin-datos">No hay clientes que coincidan.</p>
                  )}
                </div>
              )}
              <div className="form-panel__acciones" style={{ justifyContent: 'flex-start', marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-secundario"
                  onClick={() => setMostrarNuevoCliente(true)}
                >
                  + Nuevo cliente
                </button>
                <button type="button" className="btn btn-secundario" onClick={() => setClienteElegido('sin_cliente')}>
                  Sin cliente
                </button>
              </div>
            </>
          )}

          <span className="compra__etiqueta">Productos</span>
          {cargandoProductos && <p>Cargando…</p>}
          <input
            className="compra__buscador"
            type="text"
            placeholder="Buscar producto…"
            value={busquedaProducto}
            onChange={(e) => setBusquedaProducto(e.target.value)}
          />
          <div className="compra__productos">
            {productosFiltrados.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`compra__producto-btn${
                  productoIdEnCurso === p.id ? ' compra__producto-btn--activo' : ''
                }`}
                onClick={() => setProductoIdEnCurso(p.id)}
              >
                {p.nombre}
                <small>
                  {formatearPesos(p.precio_minorista)} / {p.unidad_venta}
                </small>
              </button>
            ))}
            {productosFiltrados.length === 0 && (
              <p className="compra__sin-datos">No hay productos que coincidan.</p>
            )}
            {productosSinPrecio > 0 && (
              <p className="compra__sin-datos">
                Hay {productosSinPrecio} producto{productosSinPrecio === 1 ? '' : 's'} sin precio cargado.
                No se pueden vender hasta que se les ponga precio en Productos.
              </p>
            )}
          </div>

          <div className="compra__renglon-form">
            <label>
              Cantidad{productoEnCurso ? ` (${productoEnCurso.unidad_venta})` : ''}
              <input
                type="number"
                min="0.01"
                step="0.01"
                inputMode="decimal"
                value={cantidad}
                onChange={(e) => setCantidad(e.target.value)}
              />
            </label>
            {esMayorista && (
              <label>
                Precio ($ / {productoEnCurso ? productoEnCurso.unidad_venta : 'unidad'})
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  value={precioEditado}
                  onChange={(e) => setPrecioEditado(e.target.value)}
                  disabled={!productoEnCurso}
                />
              </label>
            )}
            <button type="button" className="btn btn-principal btn-xl" onClick={agregarRenglon}>
              Agregar renglón
            </button>
          </div>

          {/* V1: costo y margen en vivo — SOLO Mayorista los ve, en ninguna
              pantalla de la Vendedora aparece el costo. */}
          {esMayorista && productoEnCurso && (
            <div style={{ marginTop: -6, marginBottom: 10 }}>
              <p style={{ color: 'var(--tinta3)', fontSize: '0.9rem', margin: '4px 0' }}>
                Costo: {costoUnitarioEnCurso != null ? formatearPesos(costoUnitarioEnCurso) : '—'} / {productoEnCurso.unidad_venta}
                {margenEnVivo != null && (
                  <>
                    {' '}· Margen: {formatearPesos(margenEnVivo)}
                    {margenPctEnVivo != null ? ` (${formatoNumero(margenPctEnVivo)}%)` : ''}
                  </>
                )}
              </p>

              {bajoCostoEnCurso && costoUnitarioEnCurso != null && (
                <p className="texto-error" style={{ fontWeight: 700 }}>
                  Estás vendiendo a {formatearPesos(precioAplicadoEnCurso)} por kilo,{' '}
                  {formatearPesos(costoUnitarioEnCurso - precioAplicadoEnCurso)} por debajo del costo. En este
                  renglón perdés {formatearPesos(perdidaRenglonEnCurso)}.
                </p>
              )}

              {difierePrecioEnCurso && (
                <div style={{ marginTop: 8 }}>
                  <span className="compra__etiqueta" style={{ marginTop: 0 }}>
                    Motivo (el precio es distinto al de lista)
                  </span>
                  <div className="grid-botones-xl">
                    {MOTIVOS_PRECIO.map((m) => (
                      <button
                        key={m.valor}
                        type="button"
                        className={`btn-seleccionable btn-xl${motivoPrecio === m.valor ? ' btn-seleccionable--activo' : ''}`}
                        onClick={() => setMotivoPrecio(m.valor)}
                      >
                        {m.etiqueta}
                      </button>
                    ))}
                  </div>
                  {motivoPrecio === 'otro' && (
                    <input
                      className="compra__buscador"
                      type="text"
                      placeholder="Contá el motivo (mínimo 3 caracteres)…"
                      value={motivoTexto}
                      onChange={(e) => setMotivoTexto(e.target.value)}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {renglones.length > 0 && (
            <table className="tabla-renglones">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Cantidad</th>
                  <th>Precio</th>
                  {esMayorista && <th>Motivo</th>}
                  <th>Subtotal</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {renglones.map((r, i) => {
                  const bajoCosto = r.costo_unitario != null && r.precio_unitario < r.costo_unitario;
                  const motivoEtiqueta = r.motivo_precio
                    ? MOTIVOS_PRECIO.find((m) => m.valor === r.motivo_precio)?.etiqueta ?? r.motivo_precio
                    : '';
                  return (
                    <tr key={i}>
                      <td>{r.producto_nombre}</td>
                      <td>
                        {formatoNumero(r.cantidad)} {r.unidad_venta}
                      </td>
                      <td className="celda-precio" style={bajoCosto ? { color: 'var(--critico)', fontWeight: 700 } : undefined}>
                        {formatearPesos(r.precio_unitario)}
                      </td>
                      {esMayorista && (
                        <td style={{ fontSize: '0.85rem' }}>
                          {motivoEtiqueta}
                          {r.motivo_texto ? `: ${r.motivo_texto}` : ''}
                          {bajoCosto && (
                            <span className="texto-error" style={{ display: 'block', fontWeight: 700 }}>
                              Bajo costo
                            </span>
                          )}
                        </td>
                      )}
                      <td className="celda-precio">{formatearPesos(r.cantidad * r.precio_unitario)}</td>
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
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={esMayorista ? 4 : 3}>Total</td>
                  <td colSpan={2} className="celda-precio">{formatearPesos(total)}</td>
                </tr>
              </tfoot>
            </table>
          )}

          <span className="compra__etiqueta">Medio de pago</span>
          <div className="grid-botones-xl">
            {MEDIOS_PAGO.map((m) => (
              <button
                key={m.valor}
                type="button"
                className={`btn-seleccionable btn-xl${medioPago === m.valor ? ' btn-seleccionable--activo' : ''}`}
                onClick={() => setMedioPago(m.valor)}
              >
                {m.etiqueta}
              </button>
            ))}
          </div>

          {errorVenta && <p className="texto-error">{errorVenta}</p>}
          {avisoVenta && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoVenta}</p>}
          <button
            type="button"
            className={`btn btn-xl${esMayorista && hayRenglonBajoCosto ? ' btn-anular' : ' btn-principal'}`}
            style={{ marginTop: 14, width: '100%' }}
            onClick={confirmarVenta}
            disabled={guardando || Boolean(motivoDeshabilitado)}
          >
            {guardando ? 'Confirmando…' : esMayorista && hayRenglonBajoCosto ? 'Vender igual' : 'Cobrar'}
          </button>

          <h3 style={{ marginTop: 24 }}>Ventas de hoy</h3>
          {cargandoVentas && <p>Cargando…</p>}
          {!cargandoVentas && ventasHoy.length === 0 && (
            <p className="compra__sin-datos">Todavía no hay ventas hoy.</p>
          )}
          {!cargandoVentas &&
            ventasHoy.map((v) => (
              <div key={v.id} className="merma-fila">
                <div className="merma-fila__info">
                  <strong>{v.numero}</strong>
                  <span>
                    {formatoFecha(v.fecha_hora)} · {v.cliente_nombre ?? 'Sin cliente'} ·{' '}
                    {ETIQUETA_MEDIO_PAGO[v.medio_pago] ?? v.medio_pago} · {formatearPesos(v.total)}
                  </span>
                  {v.anulado && v.motivo_anulacion && (
                    <span className="texto-error">Anulada: {v.motivo_anulacion}</span>
                  )}
                </div>
                <div className="merma-fila__acciones">
                  <button type="button" className="btn btn-secundario" onClick={() => setVentaTicket(v)}>
                    Ticket
                  </button>
                  {v.anulado ? (
                    <span className="badge-estado badge-estado--anulada">Anulada</span>
                  ) : (
                    <button type="button" className="btn btn-anular" onClick={() => abrirAnular(v)}>
                      Anular
                    </button>
                  )}
                </div>
              </div>
            ))}
        </div>

        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <h2>Cierre de caja</h2>

          {cargandoCierre && <p>Cargando…</p>}

          {!cargandoCierre && resumenCierre && resumenCierre.cierre && (
            <>
              <p style={{ color: 'var(--ok)', fontWeight: 700 }}>
                Ya cerraste la caja de hoy.
                {resumenCierre.cierre.confirmado_por_nombre
                  ? ` Confirmado por ${resumenCierre.cierre.confirmado_por_nombre}.`
                  : ' Falta la confirmación de la Encargada — todavía podés recontar y corregir.'}
              </p>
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
                      <td className="celda-precio">{formatearPesos(resumenCierre.cierre.esperado_efectivo)}</td>
                      <td className="celda-precio">{formatearPesos(resumenCierre.cierre.contado_efectivo)}</td>
                      <td
                        className="celda-precio"
                        style={{
                          color: Number(resumenCierre.cierre.diferencia) === 0 ? 'var(--ok)' : 'var(--critico)',
                          fontWeight: 700,
                        }}
                      >
                        {formatearPesos(resumenCierre.cierre.diferencia)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* F3 [#11]/[#41]: conteos anteriores de hoy, si ya corregiste
                  una vez — nunca se pierde ninguno. */}
              {resumenCierre.historial_anterior.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <p style={{ fontWeight: 700, color: 'var(--tinta2)' }}>
                    Conteos anteriores de hoy ({resumenCierre.historial_anterior.length}):
                  </p>
                  {resumenCierre.historial_anterior.map((h) => (
                    <p key={h.id} style={{ color: 'var(--tinta3)', fontSize: '0.9rem' }}>
                      {formatoFecha(h.creado_en)}: esperado {formatearPesos(h.esperado_efectivo)}, contado{' '}
                      {formatearPesos(h.contado_efectivo)}, diferencia {formatearPesos(h.diferencia)}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}

          {/* F3 [#11]/[#41]: el formulario de cierre reaparece si todavía no
              cerraste, o si ya cerraste pero la Encargada todavía no
              confirmó tu cierre — "Recontar y corregir" en vez de "Cerrar
              caja". Una vez confirmado, se bloquea (mismo criterio que
              vigente/corrige_a_id de C1 en el nivel encargada). */}
          {!cargandoCierre &&
            resumenCierre &&
            (!resumenCierre.cierre || resumenCierre.cierre.confirmado_por_nombre == null) && (
              <>
                <p>Esperado por medio de pago hoy:</p>
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        {MEDIOS_PAGO.map((m) => (
                          <th key={m.valor}>{m.etiqueta}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        {MEDIOS_PAGO.map((m) => (
                          <td key={m.valor} className="celda-precio">
                            {formatearPesos(resumenCierre.esperado_por_medio[m.valor] ?? 0)}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>

                <label style={{ display: 'block', marginTop: 14 }}>
                  Efectivo contado
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    className="input-celda"
                    style={{ display: 'block', marginTop: 4 }}
                    value={contadoEfectivo}
                    onChange={(e) => setContadoEfectivo(e.target.value)}
                  />
                </label>
                <label style={{ display: 'block', marginTop: 10, fontWeight: 700, color: 'var(--tinta2)' }}>
                  Observaciones (opcional)
                  <textarea
                    className="compra__textarea"
                    placeholder="Notas del cierre…"
                    value={observacionesCierre}
                    onChange={(e) => setObservacionesCierre(e.target.value)}
                  />
                </label>

                {errorCierre && <p className="texto-error">{errorCierre}</p>}
                <button
                  type="button"
                  className="btn btn-principal btn-xl"
                  style={{ marginTop: 12 }}
                  onClick={cerrarCaja}
                  disabled={guardandoCierre}
                >
                  {guardandoCierre ? 'Guardando…' : resumenCierre.cierre ? 'Recontar y corregir' : 'Cerrar caja'}
                </button>
              </>
            )}
        </div>

        <SeTira />

        <PreciosHoy />
      </main>

      {mostrarNuevoCliente && (
        <Modal titulo="Nuevo cliente" onCerrar={() => setMostrarNuevoCliente(false)}>
          <div className="form-panel">
            <label>
              Nombre
              <input value={nombreNuevoCliente} onChange={(e) => setNombreNuevoCliente(e.target.value)} autoFocus />
            </label>
            <label>
              Teléfono
              <input value={telefonoNuevoCliente} onChange={(e) => setTelefonoNuevoCliente(e.target.value)} />
            </label>
            {errorCliente && <p className="texto-error">{errorCliente}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setMostrarNuevoCliente(false)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-principal"
                onClick={crearClienteRapido}
                disabled={guardandoCliente}
              >
                {guardandoCliente ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {ventaAnular && (
        <Modal titulo={`Anular venta ${ventaAnular.numero}`} onCerrar={() => setVentaAnular(null)}>
          <div className="form-panel">
            <label>
              Motivo de la anulación
              <input value={motivoAnular} onChange={(e) => setMotivoAnular(e.target.value)} autoFocus />
            </label>
            <label>
              {anulaConAdminODueno ? 'Contraseña de Admin o Dueño' : 'PIN de la Encargada'}
              <input type="password" value={pinAnular} onChange={(e) => setPinAnular(e.target.value)} />
            </label>
            {anulaConAdminODueno && (
              <p className="texto-ayuda">Pedile la contraseña al administrador.</p>
            )}
            {errorAnular && <p className="texto-error">{errorAnular}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setVentaAnular(null)}>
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

      {/* Contenido imprimible: oculto en pantalla, visible solo al imprimir
          (ver .ticket-imprimir en global.css), mismo mecanismo que la Lista
          de precios (R4). */}
      {ventaTicket && (
        <div className="ticket-imprimir">
          <div className="ticket-imprimir__cabecera">
            <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="ticket-imprimir__logo" />
            <h2>{ventaTicket.sucursal_nombre}</h2>
            <p>
              {ventaTicket.numero} · {formatoFecha(ventaTicket.fecha_hora)}
            </p>
            <p>Vendedora: {ventaTicket.vendedora_nombre}</p>
            <p>Cliente: {ventaTicket.cliente_nombre ?? 'Sin cliente'}</p>
          </div>
          <table>
            <thead>
              <tr>
                <th>Producto</th>
                <th>Cant.</th>
                <th>Precio</th>
                <th>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              {ventaTicket.renglones.map((r, i) => (
                <tr key={i}>
                  <td>{r.producto_nombre}</td>
                  <td>
                    {formatoNumero(r.cantidad)} {r.unidad_venta}
                  </td>
                  <td>{formatearPesos(r.precio_unitario)}</td>
                  <td>{formatearPesos(Number(r.cantidad) * Number(r.precio_unitario))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Total ({ETIQUETA_MEDIO_PAGO[ventaTicket.medio_pago] ?? ventaTicket.medio_pago})</td>
                <td>{formatearPesos(ventaTicket.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </SueloClaro>
  );
}
