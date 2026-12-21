import { useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { useAuth } from '../auth/AuthContext';
import { BarraSuperior } from '../componentes/BarraSuperior';
import { Modal } from '../componentes/Modal';
import { SueloClaro } from '../layouts/SueloClaro';
import {
  actualizarCompraLocal,
  guardarCompraLocal,
  listarComprasLocales,
  type CompraLocal,
  type EstadoLocal,
  type RenglonLocal,
} from '../offline/db';
import { iniciarSincronizacionAutomatica, sincronizarCompras } from '../offline/sync';
import { formatearPesos, formatoFechaCorta } from '../utilidades/formato';
import { bytesDeBase64, comprimirFoto, dataUrlDeFoto } from '../utilidades/imagen';
import { productosParaBuscador } from '../utilidades/productos';

type Mercado = 'norte' | 'sur' | 'central';
type FormaPago = 'contado' | 'cuenta_corriente';

interface Producto {
  id: number;
  nombre: string;
  unidad_compra: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface Proveedor {
  id: number;
  nombre: string;
  mercado: Mercado;
  activo: boolean;
}

// R1: lista de compra armada por Admin/Dueño, que el camionero ve como
// checklist al abrir /compra (GET /api/listas-compra/pendientes).
interface ListaRenglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  cantidad_pedida: string;
  unidad: string;
  cantidad_comprada: string | null;
  comprado: boolean;
  observacion: string | null;
}

interface ListaCompra {
  id: number;
  numero_orden: string;
  fecha: string;
  mercado: Mercado;
  armada_por_nombre: string | null;
  estado: 'armada' | 'en_curso' | 'cerrada';
  observaciones: string | null;
  renglones: ListaRenglon[];
}

interface ProgresoRenglon {
  comprado: boolean;
  cantidad_comprada: string;
  precio: string;
  observacion: string;
}

const MERCADOS: { valor: Mercado; etiqueta: string }[] = [
  { valor: 'norte', etiqueta: 'Norte' },
  { valor: 'sur', etiqueta: 'Sur' },
  { valor: 'central', etiqueta: 'Mercado Central' },
];

const ETIQUETA_ESTADO: Record<EstadoLocal, string> = {
  borrador: 'Borrador',
  pendiente_envio: 'Pendiente de enviar',
  enviada: 'Enviada',
};

const CLAVE_CACHE_PRODUCTOS = 'verduleria_cache_productos';
const CLAVE_CACHE_PROVEEDORES = 'verduleria_cache_proveedores';
const CLAVE_CACHE_LISTAS = 'verduleria_cache_listas_pendientes';
const MAX_FOTO_BYTES = 3 * 1024 * 1024;

function guardarCache(clave: string, datos: unknown) {
  try {
    localStorage.setItem(clave, JSON.stringify(datos));
  } catch {
    // Sin espacio o navegación privada: no es crítico, se vuelve a pedir online.
  }
}

function leerCache<T>(clave: string): T[] {
  try {
    const guardado = localStorage.getItem(clave);
    return guardado ? (JSON.parse(guardado) as T[]) : [];
  } catch {
    return [];
  }
}

function esHoy(iso: string): boolean {
  return new Date(iso).toDateString() === new Date().toDateString();
}

function esEstaSemana(iso: string): boolean {
  const fecha = new Date(iso).getTime();
  const haceUnaSemana = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return fecha >= haceUnaSemana && !esHoy(iso);
}

export default function Compra() {
  const { usuario } = useAuth();

  const [enLinea, setEnLinea] = useState(navigator.onLine);
  const [pendientes, setPendientes] = useState(0);

  const [productos, setProductos] = useState<Producto[]>([]);
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [cargandoMaestros, setCargandoMaestros] = useState(true);

  // R1: lista(s) de compra pendientes del camionero. Si hay alguna, /compra
  // arranca en modo checklist con la primera; si no hay ninguna, sigue
  // funcionando como antes de R1 (carga libre).
  const [listasPendientes, setListasPendientes] = useState<ListaCompra[]>([]);
  const [cargandoLista, setCargandoLista] = useState(true);
  const listaActiva = listasPendientes[0] ?? null;

  // F2: sin orden de compra armada por Central, la pantalla no entra directo
  // a la carga libre — es una solicitud administrativa, no una compra a
  // criterio del camionero. Solo se habilita si el camionero toca el botón
  // chico "Cargar compra sin orden" (mismo flujo libre de S2, de excepción).
  const [cargaLibreForzada, setCargaLibreForzada] = useState(false);
  const puedeCargar = listaActiva !== null || cargaLibreForzada;

  const [progreso, setProgreso] = useState<Record<number, ProgresoRenglon>>({});
  const [renglonListaAbierto, setRenglonListaAbierto] = useState<number | null>(null);
  const [mostrarExtra, setMostrarExtra] = useState(false);
  const [observacionesCompra, setObservacionesCompra] = useState('');

  const [mercado, setMercado] = useState<Mercado | null>(null);
  const mercadoActivo: Mercado | null = listaActiva ? listaActiva.mercado : mercado;
  const [proveedorId, setProveedorId] = useState<number | null>(null);
  const [formaPago, setFormaPago] = useState<FormaPago | null>(null);

  const [mostrarNuevoProveedor, setMostrarNuevoProveedor] = useState(false);
  const [nombreNuevoProveedor, setNombreNuevoProveedor] = useState('');
  const [guardandoProveedor, setGuardandoProveedor] = useState(false);
  const [errorProveedor, setErrorProveedor] = useState('');

  const [busquedaProducto, setBusquedaProducto] = useState('');
  const [productoIdEnCurso, setProductoIdEnCurso] = useState<number | null>(null);
  const [cantidad, setCantidad] = useState('');
  const [precio, setPrecio] = useState('');

  const [renglones, setRenglones] = useState<RenglonLocal[]>([]);
  const [foto, setFoto] = useState<{ nombre: string; mime: string; datos_base64: string } | null>(
    null
  );
  const [procesandoFoto, setProcesandoFoto] = useState(false);
  const [errorFoto, setErrorFoto] = useState('');

  const [guardando, setGuardando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [errorGeneral, setErrorGeneral] = useState('');
  const [avisoOk, setAvisoOk] = useState('');

  const [comprasLocales, setComprasLocales] = useState<CompraLocal[]>([]);

  async function refrescarComprasLocales() {
    const todas = await listarComprasLocales();
    setComprasLocales(todas);
    setPendientes(todas.filter((c) => c.estado === 'pendiente_envio').length);
  }

  async function cargarListasPendientes() {
    setCargandoLista(true);
    try {
      const data = await apiFetch<ListaCompra[]>('/api/listas-compra/pendientes');
      setListasPendientes(data);
      guardarCache(CLAVE_CACHE_LISTAS, data);
    } catch {
      setListasPendientes(leerCache<ListaCompra>(CLAVE_CACHE_LISTAS));
    } finally {
      setCargandoLista(false);
    }
  }

  function quitarListaPendiente(id: number) {
    setListasPendientes((actual) => {
      const restantes = actual.filter((l) => l.id !== id);
      guardarCache(CLAVE_CACHE_LISTAS, restantes);
      return restantes;
    });
  }

  // Maestro de productos y proveedores: se pide una vez a la API y se guarda
  // en localStorage para que, si el celular se queda sin señal más adelante
  // (o se recarga la página offline), la pantalla no se quede en blanco.
  useEffect(() => {
    async function cargar() {
      setCargandoMaestros(true);
      try {
        const [dataProductos, dataProveedores] = await Promise.all([
          apiFetch<Producto[]>('/api/productos'),
          apiFetch<Proveedor[]>('/api/proveedores'),
        ]);
        setProductos(dataProductos.filter((p) => p.activo));
        setProveedores(dataProveedores.filter((p) => p.activo));
        guardarCache(CLAVE_CACHE_PRODUCTOS, dataProductos.filter((p) => p.activo));
        guardarCache(CLAVE_CACHE_PROVEEDORES, dataProveedores.filter((p) => p.activo));
      } catch {
        setProductos(leerCache<Producto>(CLAVE_CACHE_PRODUCTOS));
        setProveedores(leerCache<Proveedor>(CLAVE_CACHE_PROVEEDORES));
      } finally {
        setCargandoMaestros(false);
      }
    }
    cargar();
    cargarListasPendientes();
    refrescarComprasLocales();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Progreso del checklist: se reinicia cada vez que cambia la lista activa
  // (prellenado con lo que ya vino confirmado, si la había — no pasa en la
  // práctica porque una lista solo aparece acá si todavía no se cerró).
  useEffect(() => {
    if (!listaActiva) {
      setProgreso({});
      return;
    }
    const inicial: Record<number, ProgresoRenglon> = {};
    for (const r of listaActiva.renglones) {
      inicial[r.id] = {
        comprado: r.comprado,
        cantidad_comprada: r.cantidad_comprada ?? r.cantidad_pedida,
        precio: '',
        observacion: r.observacion ?? '',
      };
    }
    setProgreso(inicial);
    setRenglonListaAbierto(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listaActiva?.id]);

  // Indicador de conexión + disparadores de sync (carga, evento online, backoff).
  useEffect(() => {
    function alCambiarConexion() {
      setEnLinea(navigator.onLine);
    }
    window.addEventListener('online', alCambiarConexion);
    window.addEventListener('offline', alCambiarConexion);

    const detener = iniciarSincronizacionAutomatica(() => {
      refrescarComprasLocales();
    });

    return () => {
      window.removeEventListener('online', alCambiarConexion);
      window.removeEventListener('offline', alCambiarConexion);
      detener();
    };
  }, []);

  const proveedoresDelMercado = useMemo(
    () => proveedores.filter((p) => p.mercado === mercadoActivo),
    [proveedores, mercadoActivo]
  );

  const productosFiltrados = useMemo(
    () => productosParaBuscador(productos, busquedaProducto),
    [productos, busquedaProducto]
  );

  const totalRenglonesExtra = useMemo(() => {
    if (!renglones.some((r) => r.precio_unitario != null)) return null;
    return renglones.reduce((acc, r) => acc + (r.precio_unitario ?? 0) * r.cantidad_compra, 0);
  }, [renglones]);

  // Renglones tildados del checklist, convertidos al mismo formato que usa
  // la cola offline — se combinan con `renglones` (los agregados con
  // "Compré algo más") al armar la compra.
  const renglonesChecklist = useMemo<RenglonLocal[]>(() => {
    if (!listaActiva) return [];
    return listaActiva.renglones
      .filter((r) => progreso[r.id]?.comprado)
      .map((r) => {
        const p = progreso[r.id];
        return {
          producto_id: r.producto_id,
          producto_nombre: r.producto_nombre,
          unidad_compra: r.unidad,
          cantidad_compra: Number(p.cantidad_comprada),
          precio_unitario: p.precio.trim() ? Number(p.precio) : null,
          lista_renglon_id: r.id,
          observacion: p.observacion.trim() ? p.observacion.trim() : null,
        };
      });
  }, [listaActiva, progreso]);

  const totalRenglonesActivos = renglonesChecklist.length + renglones.length;

  function elegirMercado(valor: Mercado) {
    setMercado(valor);
    setProveedorId(null);
  }

  async function crearProveedorRapido() {
    if (!mercadoActivo) return;
    const nombre = nombreNuevoProveedor.trim();
    if (!nombre) {
      setErrorProveedor('Poné el nombre del puesto');
      return;
    }
    setGuardandoProveedor(true);
    setErrorProveedor('');
    try {
      const nuevo = await apiFetch<Proveedor>('/api/proveedores', {
        method: 'POST',
        body: JSON.stringify({ nombre, mercado: mercadoActivo, activo: true }),
      });
      setProveedores((actual) => [...actual, nuevo]);
      setProveedorId(nuevo.id);
      setMostrarNuevoProveedor(false);
      setNombreNuevoProveedor('');
    } catch (err) {
      setErrorProveedor(
        err instanceof ApiError
          ? err.message
          : 'Sin conexión: no se puede dar de alta un puesto nuevo offline'
      );
    } finally {
      setGuardandoProveedor(false);
    }
  }

  function agregarRenglon() {
    setErrorGeneral('');
    if (!productoIdEnCurso) {
      setErrorGeneral('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidad);
    if (!cantidad || !(cantidadNum > 0)) {
      setErrorGeneral('La cantidad tiene que ser mayor a cero');
      return;
    }
    const producto = productos.find((p) => p.id === productoIdEnCurso);
    if (!producto) return;

    const nuevoRenglon: RenglonLocal = {
      producto_id: producto.id,
      producto_nombre: producto.nombre,
      unidad_compra: producto.unidad_compra,
      cantidad_compra: cantidadNum,
      precio_unitario: precio.trim() ? Number(precio) : null,
    };
    setRenglones((actual) => [...actual, nuevoRenglon]);
    setProductoIdEnCurso(null);
    setCantidad('');
    setPrecio('');
    setBusquedaProducto('');
  }

  function quitarRenglon(indice: number) {
    setRenglones((actual) => actual.filter((_, i) => i !== indice));
  }

  function abrirRenglonLista(id: number) {
    setRenglonListaAbierto((actual) => (actual === id ? null : id));
  }

  function actualizarProgreso(id: number, cambios: Partial<ProgresoRenglon>) {
    setProgreso((actual) => ({
      ...actual,
      [id]: { ...(actual[id] ?? { comprado: false, cantidad_comprada: '', precio: '', observacion: '' }), ...cambios },
    }));
  }

  function confirmarRenglonLista(r: ListaRenglon) {
    const p = progreso[r.id];
    const cantidadNum = Number(p?.cantidad_comprada);
    if (!p?.cantidad_comprada || !(cantidadNum > 0)) {
      setErrorGeneral('La cantidad comprada tiene que ser mayor a cero');
      return;
    }
    setErrorGeneral('');
    actualizarProgreso(r.id, { comprado: true });
    setRenglonListaAbierto(null);
  }

  function desmarcarRenglonLista(id: number) {
    actualizarProgreso(id, { comprado: false });
    setRenglonListaAbierto(null);
  }

  async function elegirFoto(e: ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setErrorFoto('');
    setProcesandoFoto(true);
    try {
      const comprimida = await comprimirFoto(archivo);
      if (bytesDeBase64(comprimida.datos_base64) > MAX_FOTO_BYTES) {
        setErrorFoto('La foto sigue pesando más de 3 MB, probá con otra');
        return;
      }
      setFoto(comprimida);
    } catch {
      setErrorFoto('No se pudo procesar la foto');
    } finally {
      setProcesandoFoto(false);
    }
  }

  function limpiarFormulario(mantenerMercado: boolean) {
    setMercado(mantenerMercado ? mercado : null);
    setProveedorId(null);
    setFormaPago(null);
    setRenglones([]);
    setFoto(null);
    setBusquedaProducto('');
    setProductoIdEnCurso(null);
    setCantidad('');
    setPrecio('');
    setProgreso({});
    setRenglonListaAbierto(null);
    setMostrarExtra(false);
    setObservacionesCompra('');
  }

  function construirCompraLocal(estado: EstadoLocal): CompraLocal | null {
    const todosRenglones = [...renglonesChecklist, ...renglones];
    if (!mercadoActivo || !proveedorId || !formaPago || todosRenglones.length === 0 || !usuario) {
      return null;
    }
    const proveedor = proveedores.find((p) => p.id === proveedorId);
    return {
      uuid_cliente: crypto.randomUUID(),
      mercado: mercadoActivo,
      proveedor_id: proveedorId,
      proveedor_nombre: proveedor?.nombre ?? '',
      forma_pago: formaPago,
      renglones: todosRenglones,
      foto,
      estado,
      camionero_id: usuario.id,
      creado_en: new Date().toISOString(),
      lista_id: listaActiva?.id ?? null,
      numero_orden: listaActiva?.numero_orden ?? null,
      observaciones: observacionesCompra.trim() ? observacionesCompra.trim() : null,
    };
  }

  async function guardarBorrador() {
    setErrorGeneral('');
    setAvisoOk('');
    const compra = construirCompraLocal('borrador');
    if (!compra) {
      setErrorGeneral('Completá mercado, puesto, forma de pago y al menos un renglón');
      return;
    }
    setGuardando(true);
    try {
      await guardarCompraLocal(compra);
      await refrescarComprasLocales();
      setAvisoOk('Compra guardada en el celular como borrador');
      limpiarFormulario(true);
    } catch (err) {
      setErrorGeneral(err instanceof Error ? err.message : 'No se pudo guardar');
    } finally {
      setGuardando(false);
    }
  }

  const motivoEnviarDeshabilitado = !mercadoActivo
    ? 'Elegí el mercado'
    : !proveedorId
    ? 'Elegí el puesto'
    : !formaPago
    ? 'Elegí la forma de pago'
    : totalRenglonesActivos === 0
    ? listaActiva
      ? 'Tildá al menos un producto o agregá uno nuevo'
      : 'Agregá al menos un renglón'
    : !foto
    ? 'Sacá la foto del ticket para poder enviar'
    : '';

  async function enviarCompra() {
    setErrorGeneral('');
    setAvisoOk('');
    if (motivoEnviarDeshabilitado) {
      setErrorGeneral(motivoEnviarDeshabilitado);
      return;
    }
    const compra = construirCompraLocal('pendiente_envio');
    if (!compra) {
      setErrorGeneral(motivoEnviarDeshabilitado || 'Faltan datos de la compra');
      return;
    }
    setEnviando(true);
    try {
      await guardarCompraLocal(compra);
      await refrescarComprasLocales();
      const listaEnviada = listaActiva;
      limpiarFormulario(true);
      if (listaEnviada) {
        quitarListaPendiente(listaEnviada.id);
      }
      setAvisoOk('Sin conexión, se guarda en el celular. Se manda solo apenas vuelva la señal.');
      // Si hay señal ahora mismo, no hace falta esperar al próximo backoff.
      sincronizarCompras().then(refrescarComprasLocales);
    } catch (err) {
      setErrorGeneral(err instanceof Error ? err.message : 'No se pudo guardar la compra');
    } finally {
      setEnviando(false);
    }
  }

  async function sincronizarAhora() {
    setAvisoOk('');
    const { enviadas, fallidas } = await sincronizarCompras();
    await refrescarComprasLocales();
    if (enviadas > 0 && fallidas === 0) {
      setAvisoOk(`${enviadas} compra(s) enviada(s)`);
    } else if (fallidas > 0) {
      setErrorGeneral('No se pudo conectar con el servidor, se sigue intentando solo');
    }
  }

  // Buscador + grid de productos + alta de renglón — igual en el modo libre
  // (sección "Renglones") y en el checklist ("Compré algo más"). Se llama
  // como función, no como componente, para no perder el foco de los inputs
  // en cada render (declarar un componente adentro del render remontaría
  // los inputs cada vez).
  function bloqueAgregarProducto(): ReactNode {
    return (
      <>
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
              <small>por {p.unidad_compra}</small>
            </button>
          ))}
          {productosFiltrados.length === 0 && (
            <p className="compra__sin-datos">No hay productos que coincidan.</p>
          )}
        </div>

        <div className="compra__renglon-form">
          <label>
            Cantidad{productoIdEnCurso ? ` (${productos.find((p) => p.id === productoIdEnCurso)?.unidad_compra})` : ''}
            <input
              type="number"
              min="0.01"
              step="0.01"
              inputMode="decimal"
              value={cantidad}
              onChange={(e) => setCantidad(e.target.value)}
            />
          </label>
          <label>
            Precio unitario (opcional)
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={precio}
              onChange={(e) => setPrecio(e.target.value)}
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
                <th>Precio</th>
                <th>Subtotal</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {renglones.map((r, i) => (
                <tr key={i}>
                  <td>{r.producto_nombre}</td>
                  <td>
                    {r.cantidad_compra} {r.unidad_compra}
                  </td>
                  <td className="celda-precio">
                    {r.precio_unitario != null ? formatearPesos(r.precio_unitario) : '—'}
                  </td>
                  <td className="celda-precio">
                    {r.precio_unitario != null
                      ? formatearPesos(r.precio_unitario * r.cantidad_compra)
                      : '—'}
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
            {totalRenglonesExtra != null && (
              <tfoot>
                <tr>
                  <td colSpan={3}>Total</td>
                  <td colSpan={2} className="celda-precio">{formatearPesos(totalRenglonesExtra)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        )}
      </>
    );
  }

  const comprasHoy = comprasLocales.filter((c) => esHoy(c.creado_en));
  const comprasSemana = comprasLocales.filter((c) => esEstaSemana(c.creado_en));

  if (!usuario) return null;

  const indicador = enLinea ? (
    pendientes > 0 ? (
      <span className="barra-superior__indicador barra-superior__indicador--pendientes">
        {pendientes} pendiente{pendientes === 1 ? '' : 's'} de enviar
      </span>
    ) : null
  ) : (
    <span className="barra-superior__indicador barra-superior__indicador--offline">
      Sin conexión{pendientes > 0 ? ` · ${pendientes} pendiente(s)` : ''}
    </span>
  );

  return (
    <SueloClaro>
      <BarraSuperior titulo="Compra del día" extra={indicador} />
      <main className="contenido compra">
        {(cargandoMaestros || cargandoLista) && <p>Cargando productos y puestos…</p>}

        {/* F2: cabecera fija — siempre arriba, con la orden del día o, si no
            hay ninguna, el aviso de que la carga libre es la excepción. */}
        {!cargandoLista && (
          <section className="compra__seccion checklist-orden">
            {listaActiva ? (
              <>
                <h2>Orden {listaActiva.numero_orden}</h2>
                <p style={{ margin: 0 }}>
                  {formatoFechaCorta(listaActiva.fecha)} ·{' '}
                  {MERCADOS.find((m) => m.valor === listaActiva.mercado)?.etiqueta ?? listaActiva.mercado} ·
                  solicitada por {listaActiva.armada_por_nombre ?? '—'}
                </p>
                {listaActiva.observaciones && (
                  <p className="compra__sin-datos" style={{ marginBottom: 0 }}>
                    "{listaActiva.observaciones}"
                  </p>
                )}
              </>
            ) : (
              <>
                <h2>No hay orden de compra para hoy</h2>
                <p style={{ margin: 0 }}>
                  Central todavía no armó tu pedido. Acá se lleva lo que piden, no se compra a criterio propio.
                </p>
                {!cargaLibreForzada && (
                  <button
                    type="button"
                    className="btn btn-secundario"
                    style={{ marginTop: 10 }}
                    onClick={() => setCargaLibreForzada(true)}
                  >
                    Cargar compra sin orden
                  </button>
                )}
              </>
            )}
          </section>
        )}

        {puedeCargar && (
        <>
        <section className="compra__seccion">
          <h2>1 · {listaActiva ? 'Puesto y forma de pago' : 'Mercado y puesto'}</h2>

          {!listaActiva && (
            <>
              <span className="compra__etiqueta">Mercado</span>
              <div className="grid-botones-xl">
                {MERCADOS.map((m) => (
                  <button
                    key={m.valor}
                    type="button"
                    className={`btn-seleccionable btn-xl${
                      mercado === m.valor ? ' btn-seleccionable--activo' : ''
                    }`}
                    onClick={() => elegirMercado(m.valor)}
                  >
                    {m.etiqueta}
                  </button>
                ))}
              </div>
            </>
          )}

          {mercadoActivo && (
            <>
              <span className="compra__etiqueta">Puesto</span>
              <div className="compra__proveedores">
                {proveedoresDelMercado.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn-seleccionable${
                      proveedorId === p.id ? ' btn-seleccionable--activo' : ''
                    }`}
                    onClick={() => setProveedorId(p.id)}
                  >
                    {p.nombre}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn-seleccionable btn-seleccionable--secundario"
                  onClick={() => setMostrarNuevoProveedor(true)}
                  disabled={!enLinea}
                  title={enLinea ? undefined : 'Necesitás conexión para dar de alta un puesto nuevo'}
                >
                  + Nuevo puestero
                </button>
                {proveedoresDelMercado.length === 0 && (
                  <p className="compra__sin-datos">Todavía no hay puestos cargados en este mercado.</p>
                )}
              </div>
            </>
          )}

          <span className="compra__etiqueta">Forma de pago</span>
          <div className="grid-botones-xl">
            <button
              type="button"
              className={`btn-seleccionable btn-xl${
                formaPago === 'contado' ? ' btn-seleccionable--activo' : ''
              }`}
              onClick={() => setFormaPago('contado')}
            >
              Contado
            </button>
            <button
              type="button"
              className={`btn-seleccionable btn-xl${
                formaPago === 'cuenta_corriente' ? ' btn-seleccionable--activo' : ''
              }`}
              onClick={() => setFormaPago('cuenta_corriente')}
            >
              Cuenta corriente
            </button>
          </div>
        </section>

        {listaActiva ? (
          <section className="compra__seccion">
            <h2>2 · Checklist</h2>
            {listaActiva.renglones.map((r) => {
              const p = progreso[r.id] ?? {
                comprado: false,
                cantidad_comprada: r.cantidad_pedida,
                precio: '',
                observacion: '',
              };
              const abierto = renglonListaAbierto === r.id;
              return (
                <div key={r.id}>
                  <button
                    type="button"
                    className={`checklist-item${p.comprado ? ' checklist-item--comprado' : ''}`}
                    onClick={() => abrirRenglonLista(r.id)}
                  >
                    <span className="checklist-item__check">{p.comprado ? '✓' : ''}</span>
                    <span className="checklist-item__info">
                      <strong>{r.producto_nombre}</strong>
                      <small>
                        {r.cantidad_pedida} {r.unidad} pedidos
                        {p.comprado ? ` · comprado: ${p.cantidad_comprada} ${r.unidad}` : ''}
                      </small>
                    </span>
                  </button>
                  {abierto && (
                    <div className="checklist-item__detalle">
                      <label>
                        Cantidad comprada ({r.unidad})
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          inputMode="decimal"
                          value={p.cantidad_comprada}
                          onChange={(e) =>
                            actualizarProgreso(r.id, { cantidad_comprada: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Precio unitario (opcional)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={p.precio}
                          onChange={(e) => actualizarProgreso(r.id, { precio: e.target.value })}
                        />
                      </label>
                      <label>
                        Observación (opcional)
                        <input
                          type="text"
                          value={p.observacion}
                          onChange={(e) => actualizarProgreso(r.id, { observacion: e.target.value })}
                        />
                      </label>
                      <div className="checklist-item__detalle-acciones">
                        <button
                          type="button"
                          className="btn btn-principal"
                          onClick={() => confirmarRenglonLista(r)}
                        >
                          {p.comprado ? 'Guardar cambios' : 'Confirmar'}
                        </button>
                        {p.comprado && (
                          <button
                            type="button"
                            className="btn btn-secundario"
                            onClick={() => desmarcarRenglonLista(r.id)}
                          >
                            Marcar no conseguido
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secundario"
                          onClick={() => setRenglonListaAbierto(null)}
                        >
                          Cerrar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            <div className="checklist-extra">
              {!mostrarExtra ? (
                <button
                  type="button"
                  className="btn btn-secundario btn-xl"
                  onClick={() => setMostrarExtra(true)}
                >
                  + Compré algo más
                </button>
              ) : (
                <>
                  <h3>¿Compraste algo que no estaba pedido?</h3>
                  {bloqueAgregarProducto()}
                </>
              )}
            </div>
          </section>
        ) : (
          <section className="compra__seccion">
            <h2>2 · Renglones</h2>
            {bloqueAgregarProducto()}
          </section>
        )}

        <section className="compra__seccion">
          <h2>3 · Foto del ticket</h2>
          <div className="compra__foto">
            {!foto && (
              <label className="compra__foto-input">
                {procesandoFoto ? 'Procesando foto…' : '📷 Sacar/elegir foto del ticket'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={elegirFoto}
                  disabled={procesandoFoto}
                  style={{ display: 'none' }}
                />
              </label>
            )}
            {foto && (
              <div className="compra__foto-miniatura">
                <img src={dataUrlDeFoto(foto)} alt="Ticket" />
                <button type="button" className="btn btn-secundario" onClick={() => setFoto(null)}>
                  Sacar otra
                </button>
              </div>
            )}
            {errorFoto && <p className="texto-error">{errorFoto}</p>}
          </div>
        </section>

        <section className="compra__seccion">
          <h2>Observaciones</h2>
          <textarea
            className="compra__textarea"
            placeholder="Notas para esta compra (opcional)…"
            value={observacionesCompra}
            onChange={(e) => setObservacionesCompra(e.target.value)}
          />
        </section>

        <section className="compra__seccion compra__acciones">
          {errorGeneral && <p className="texto-error">{errorGeneral}</p>}
          {avisoOk && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoOk}</p>}
          <button
            type="button"
            className="btn btn-secundario btn-xl"
            onClick={guardarBorrador}
            disabled={guardando || enviando}
          >
            {guardando ? 'Guardando…' : 'Guardar'}
          </button>
          <button
            type="button"
            className="btn btn-principal btn-xl"
            onClick={enviarCompra}
            disabled={Boolean(motivoEnviarDeshabilitado) || guardando || enviando}
          >
            {enviando ? 'Enviando…' : 'Enviar compra'}
          </button>
          {motivoEnviarDeshabilitado && (
            <p className="compra__motivo-deshabilitado">
              No se puede enviar todavía: {motivoEnviarDeshabilitado.toLowerCase()}.
            </p>
          )}
        </section>
        </>
        )}

        <section className="compra__seccion">
          <div className="seccion__cabecera">
            <h2>Mis compras</h2>
            <button type="button" className="btn btn-secundario" onClick={sincronizarAhora}>
              Sincronizar ahora
            </button>
          </div>

          <div className="mis-compras__grupo">
            <h3>Hoy</h3>
            {comprasHoy.length === 0 && <p className="compra__sin-datos">Todavía no cargaste nada hoy.</p>}
            {comprasHoy.map((c) => (
              <div className="mis-compras__item" key={c.uuid_cliente}>
                <div className="mis-compras__info">
                  <strong>{c.proveedor_nombre || c.mercado}</strong>
                  <span>
                    {c.mercado} · {c.renglones.length} renglón(es)
                    {c.numero_orden ? ` · Orden ${c.numero_orden}` : ''}
                  </span>
                </div>
                <span className={`badge-estado badge-estado--${c.estado}`}>
                  {ETIQUETA_ESTADO[c.estado]}
                </span>
              </div>
            ))}
          </div>

          <div className="mis-compras__grupo">
            <h3>Esta semana</h3>
            {comprasSemana.length === 0 && (
              <p className="compra__sin-datos">Nada más en los últimos 7 días.</p>
            )}
            {comprasSemana.map((c) => (
              <div className="mis-compras__item" key={c.uuid_cliente}>
                <div className="mis-compras__info">
                  <strong>{c.proveedor_nombre || c.mercado}</strong>
                  <span>
                    {c.mercado} · {c.renglones.length} renglón(es)
                    {c.numero_orden ? ` · Orden ${c.numero_orden}` : ''}
                  </span>
                </div>
                <span className={`badge-estado badge-estado--${c.estado}`}>
                  {ETIQUETA_ESTADO[c.estado]}
                </span>
              </div>
            ))}
          </div>
        </section>
      </main>

      {mostrarNuevoProveedor && (
        <Modal titulo="Nuevo puestero" onCerrar={() => setMostrarNuevoProveedor(false)}>
          <div className="form-panel">
            <label>
              Nombre del puesto
              <input
                value={nombreNuevoProveedor}
                onChange={(e) => setNombreNuevoProveedor(e.target.value)}
                placeholder={`Puesto — ${mercadoActivo ?? ''}`}
              />
            </label>
            {errorProveedor && <p className="texto-error">{errorProveedor}</p>}
            <div className="form-panel__acciones">
              <button
                type="button"
                className="btn btn-secundario"
                onClick={() => setMostrarNuevoProveedor(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-principal"
                onClick={crearProveedorRapido}
                disabled={guardandoProveedor}
              >
                {guardandoProveedor ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </SueloClaro>
  );
}
