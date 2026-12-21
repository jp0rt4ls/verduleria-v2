import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch, apiFetchBlob, ApiError } from '../api/cliente';
import { BarraSuperior } from '../componentes/BarraSuperior';
import { Modal } from '../componentes/Modal';
import { useAuth } from '../auth/AuthContext';
import { COLOR_ROL } from '../auth/roles';
import { SueloOscuro } from '../layouts/SueloOscuro';
import { comprimirFoto, bytesDeBase64, type FotoComprimida } from '../utilidades/imagen';
import { formatoFecha, formatoNumero, formatearPesos } from '../utilidades/formato';
import { Selector } from '../componentes/Selector';

interface RenglonCompra {
  id: number;
  producto_nombre: string;
  unidad_compra: string;
  cantidad_compra: string;
  cantidad_descargada: string | null;
}

interface Compra {
  id: number;
  proveedor_nombre: string;
  camionero_nombre: string;
  mercado: string;
  estado: string;
  anulado: boolean;
  descarga_confirmada_en: string | null;
  renglones: RenglonCompra[];
}

const ETIQUETA_MERCADO: Record<string, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

// S7 · Cierre consolidado de Central ---------------------------------------

interface CierreSucursalResumen {
  sucursal_id: number;
  sucursal_nombre: string;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
}

interface CierreCentral {
  id: number;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  usuario_nombre: string;
  creado_en: string;
}

interface ResumenCentral {
  fecha: string;
  sucursales: { sucursal_id: number; sucursal_nombre: string; cierre: CierreSucursalResumen | null }[];
  sucursales_sin_cerrar: string[];
  cierre_central: CierreCentral | null;
  // F3 [#11]/[#41]: conteos anteriores de hoy, si ya se corrigió Central una
  // vez — nunca se pierde ninguno.
  historial_central: CierreCentral[];
}

// S9 · Cuentas corrientes y Caja Central -------------------------------------

type Medio = 'efectivo' | 'transferencia' | 'tarjeta' | 'qr';
type Bucket = 'al_dia' | '0-30' | '30-60' | '+60' | null;

interface CuentaCliente {
  cliente_id: number;
  cliente_nombre: string;
  telefono: string | null;
  categoria: string | null;
  plazo_dias: number | null;
  saldo: number;
  vencimiento_pendiente: string | null;
  dias_atraso: number | null;
  bucket: Bucket;
}

interface CuentaProveedor {
  proveedor_id: number;
  proveedor_nombre: string;
  mercado: string;
  saldo: number;
  vencimiento_pendiente: string | null;
  dias_atraso: number | null;
  bucket: Bucket;
}

interface CajaMovimiento {
  id: number;
  tipo: 'ingreso' | 'egreso';
  categoria: string;
  medio: string | null;
  importe: string;
  sucursal_nombre: string | null;
  usuario_nombre: string;
  comprobante_adjunto_id: number | null;
  fecha_hora: string;
  anulado: boolean;
  referencia_tipo: string | null;
}

interface Sucursal {
  id: number;
  nombre: string;
  // C1 · para armar el selector de "Registros del día" (solo las locales,
  // donde se vende al público — el depósito no cierra caja de mostrador).
  tipo?: string;
}

const ETIQUETA_CATEGORIA_MOV: Record<string, string> = {
  venta: 'Venta',
  cobro_cliente: 'Cobro a cliente',
  pago_proveedor: 'Pago a proveedor',
  alquiler: 'Alquiler',
  sueldos: 'Sueldos',
  servicios: 'Servicios',
  combustible: 'Combustible',
  flete: 'Flete',
  mantenimiento: 'Mantenimiento',
  retiro_dueno: 'Retiro del dueño',
  otro: 'Otro',
};

const ETIQUETA_MEDIO: Record<string, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  qr: 'QR',
};

const ETIQUETA_BUCKET: Record<string, string> = {
  al_dia: 'Al día',
  '0-30': '0–30 días',
  '30-60': '30–60 días',
  '+60': '+60 días',
};

const CATEGORIAS_GASTO = ['alquiler', 'sueldos', 'servicios', 'combustible', 'flete', 'mantenimiento', 'otro'] as const;

function colorBucket(bucket: Bucket): { fondo: string; letra: string } {
  if (bucket === '30-60') return { fondo: 'var(--aviso-bg)', letra: 'var(--aviso)' };
  if (bucket === '+60') return { fondo: 'var(--critico-bg)', letra: 'var(--critico)' };
  return { fondo: 'var(--ok-bg)', letra: 'var(--ok)' };
}

// Las fechas que llegan de acá son columnas `date` (YYYY-MM-DD, sin hora):
// se parsean a mano para no arrastrar corrimientos de huso horario de
// `new Date('YYYY-MM-DD')` (mismo criterio que formatoFechaCorta en
// utilidades/formato.ts, R1 — acá con año porque un vencimiento puede caer
// en otro año).
function formatoFechaVencimiento(fecha: string): string {
  const [anio, mes, dia] = fecha.slice(0, 10).split('-');
  return `${dia}/${mes}/${anio}`;
}

// C1 · Puesto de Caja General -------------------------------------------------

type TabCaja = 'rendiciones' | 'registros' | 'central' | 'historial';

type EstadoRendicion = 'sin_cerrar' | 'cerrado' | 'revisado' | 'observado';

const ETIQUETA_ESTADO_RENDICION: Record<EstadoRendicion, string> = {
  sin_cerrar: 'Sin cerrar',
  cerrado: 'Cerrado',
  revisado: 'Revisado',
  observado: 'Observado',
};

interface RendicionCierre {
  id: number;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  esperado_por_medio: Record<string, string>;
  usuario_nombre: string;
  creado_en: string;
  nota_observacion: string | null;
  diferencia_supera_umbral: boolean;
}

interface RendicionHistorialItem {
  id: number;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  usuario_nombre: string;
  creado_en: string;
  revision: { estado: 'revisado' | 'observado'; nota: string | null; fecha_hora: string } | null;
}

interface RendicionSucursal {
  sucursal_id: number;
  sucursal_nombre: string;
  estado: EstadoRendicion;
  cierre: RendicionCierre | null;
  historial_anterior: RendicionHistorialItem[];
}

interface RendicionesResumen {
  fecha: string;
  sucursales: RendicionSucursal[];
  umbral_diferencia: number;
  sucursales_sin_cerrar: string[];
  diferencias_criticas: { sucursal_nombre: string; diferencia: string }[];
}

interface HistorialDia {
  fecha: string;
  sucursales: { sucursal_id: number; sucursal_nombre: string; estado: EstadoRendicion }[];
}

// Registros del día (C1), solo lectura ---------------------------------------

type SubtabRegistro = 'ventas' | 'mermas' | 'gastos' | 'transferencias' | 'pedidos_mayoristas';

const ETIQUETA_SUBTAB_REGISTRO: Record<SubtabRegistro, string> = {
  ventas: 'Ventas',
  mermas: 'Mermas',
  gastos: 'Gastos',
  transferencias: 'Transferencias recibidas',
  pedidos_mayoristas: 'Pedidos mayoristas entregados',
};

const ETIQUETA_MOTIVO_MERMA: Record<string, string> = {
  se_paso: 'Se pasó',
  vino_mal: 'Vino mal',
  se_rompio: 'Se rompió',
};

const ETIQUETA_ESTADO_MERMA: Record<string, string> = {
  pendiente: 'Pendiente',
  confirmada: 'Confirmada',
  rechazada: 'Rechazada',
};

interface VentaRegistro {
  id: number;
  numero: string;
  fecha_hora: string;
  medio_pago: string;
  total: string;
  anulado: boolean;
  vendedora_nombre: string;
  cliente_nombre: string | null;
}

interface MermaRegistro {
  id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  motivo: string;
  estado: string;
  cargado_por_nombre: string;
  fecha_hora: string;
}

interface GastoRegistro {
  id: number;
  fecha: string;
  tipo: string;
  categoria: string;
  importe: string;
  descripcion: string | null;
  anulado: boolean;
  cargado_por_nombre: string;
}

interface TransferenciaRegistro {
  id: number;
  destino_nombre: string;
  estado: string;
  fecha_recepcion: string | null;
  recibida_por_nombre: string | null;
  pedido_numero: string | null;
}

interface PedidoMayoristaRegistro {
  id: number;
  numero: string;
  cliente_nombre: string;
  estado: string;
  fecha_entrega: string | null;
  total: string | null;
}

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function Caja() {
  const { usuario } = useAuth();

  const [compras, setCompras] = useState<Compra[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [valores, setValores] = useState<Record<number, Record<number, string>>>({});
  const [guardandoId, setGuardandoId] = useState<number | null>(null);
  const [errorGuardado, setErrorGuardado] = useState('');

  // C1 · pestaña activa. F5: el menú del Tablero linkea acá con
  // `?tab=central` para el ítem "Cuentas corrientes" (viven dentro de la
  // pestaña "Caja Central") — si no viene el parámetro o es inválido, arranca
  // en "Rendiciones del día" como siempre.
  const [searchParams] = useSearchParams();
  const tabInicial = searchParams.get('tab');
  const [tab, setTab] = useState<TabCaja>(
    tabInicial === 'central' || tabInicial === 'registros' || tabInicial === 'historial'
      ? tabInicial
      : 'rendiciones'
  );

  // S7 · Cierre consolidado de Central
  const [resumenCentral, setResumenCentral] = useState<ResumenCentral | null>(null);
  const [cargandoCentral, setCargandoCentral] = useState(true);
  const [contadoCentral, setContadoCentral] = useState('');
  const [observacionesCentral, setObservacionesCentral] = useState('');
  const [errorCentral, setErrorCentral] = useState('');
  const [cerrandoCentral, setCerrandoCentral] = useState(false);

  // S9 · Cuentas corrientes
  const [cuentasClientes, setCuentasClientes] = useState<CuentaCliente[]>([]);
  const [cuentasProveedores, setCuentasProveedores] = useState<CuentaProveedor[]>([]);
  const [cargandoCuentas, setCargandoCuentas] = useState(true);
  const [errorCuentas, setErrorCuentas] = useState('');

  const [cobrando, setCobrando] = useState<CuentaCliente | null>(null);
  const [importeCobro, setImporteCobro] = useState('');
  const [medioCobro, setMedioCobro] = useState<Medio>('efectivo');
  const [errorCobro, setErrorCobro] = useState('');
  const [guardandoCobro, setGuardandoCobro] = useState(false);

  const [pagando, setPagando] = useState<CuentaProveedor | null>(null);
  const [importePago, setImportePago] = useState('');
  const [medioPago, setMedioPago] = useState<Medio>('efectivo');
  const [errorPago, setErrorPago] = useState('');
  const [guardandoPago, setGuardandoPago] = useState(false);

  // F3 [#21] · Ajuste de cuenta corriente (cliente o proveedor): + o −, con
  // motivo obligatorio.
  const [ajustando, setAjustando] = useState<
    { tipo: 'cliente'; cuenta: CuentaCliente } | { tipo: 'proveedor'; cuenta: CuentaProveedor } | null
  >(null);
  const [importeAjuste, setImporteAjuste] = useState('');
  const [motivoAjuste, setMotivoAjuste] = useState('');
  const [errorAjuste, setErrorAjuste] = useState('');
  const [guardandoAjuste, setGuardandoAjuste] = useState(false);

  // S9 · Gastos (carga rápida, mismos campos que Tablero → Gastos) y retiros
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [categoriaGasto, setCategoriaGasto] = useState<(typeof CATEGORIAS_GASTO)[number]>('otro');
  const [importeGasto, setImporteGasto] = useState('');
  const [descripcionGasto, setDescripcionGasto] = useState('');
  const [sucursalGasto, setSucursalGasto] = useState<number | ''>('');
  const [comprobanteGasto, setComprobanteGasto] = useState<FotoComprimida | null>(null);
  const [procesandoComprobanteGasto, setProcesandoComprobanteGasto] = useState(false);
  const [guardandoGasto, setGuardandoGasto] = useState(false);
  const [errorGasto, setErrorGasto] = useState('');
  const [avisoGasto, setAvisoGasto] = useState('');

  const [importeRetiro, setImporteRetiro] = useState('');
  const [medioRetiro, setMedioRetiro] = useState<Medio>('efectivo');
  const [descripcionRetiro, setDescripcionRetiro] = useState('');
  const [comprobanteRetiro, setComprobanteRetiro] = useState<FotoComprimida | null>(null);
  const [procesandoComprobanteRetiro, setProcesandoComprobanteRetiro] = useState(false);
  const [guardandoRetiro, setGuardandoRetiro] = useState(false);
  const [errorRetiro, setErrorRetiro] = useState('');
  const [avisoRetiro, setAvisoRetiro] = useState('');

  const [movimientos, setMovimientos] = useState<CajaMovimiento[]>([]);
  const [cargandoMovimientos, setCargandoMovimientos] = useState(true);

  // C1 · Rendiciones del día
  const [rendiciones, setRendiciones] = useState<RendicionesResumen | null>(null);
  const [cargandoRendiciones, setCargandoRendiciones] = useState(true);
  const [observando, setObservando] = useState<RendicionSucursal | null>(null);
  const [notaObservacion, setNotaObservacion] = useState('');
  const [guardandoRevisionId, setGuardandoRevisionId] = useState<number | null>(null);
  const [errorRevision, setErrorRevision] = useState('');

  // C1 · Registros del día
  const [sucursalRegistro, setSucursalRegistro] = useState<number | ''>('');
  const [fechaRegistro, setFechaRegistro] = useState(hoyISO());
  const [subtabRegistro, setSubtabRegistro] = useState<SubtabRegistro>('ventas');
  const [registrosVentas, setRegistrosVentas] = useState<VentaRegistro[]>([]);
  const [registrosMermas, setRegistrosMermas] = useState<MermaRegistro[]>([]);
  const [registrosGastos, setRegistrosGastos] = useState<GastoRegistro[]>([]);
  const [registrosTransferencias, setRegistrosTransferencias] = useState<TransferenciaRegistro[]>([]);
  const [registrosPedidos, setRegistrosPedidos] = useState<PedidoMayoristaRegistro[]>([]);
  const [cargandoRegistros, setCargandoRegistros] = useState(false);
  // Contador del pedido vigente de "Registros del día" — ver cargarRegistros.
  const registrosPedidoIdRef = useRef(0);

  // C1 · Historial
  const [historial, setHistorial] = useState<HistorialDia[]>([]);
  const [cargandoHistorial, setCargandoHistorial] = useState(true);

  const sucursalesLocal = useMemo(() => sucursales.filter((s) => s.tipo === 'local'), [sucursales]);

  async function cargarResumenCentral() {
    setCargandoCentral(true);
    try {
      const data = await apiFetch<ResumenCentral>('/api/cierres-caja/resumen-central');
      setResumenCentral(data);
    } catch {
      setResumenCentral(null);
    } finally {
      setCargandoCentral(false);
    }
  }

  async function cerrarCentral() {
    setErrorCentral('');
    const contadoNum = Number(contadoCentral);
    if (contadoCentral.trim() === '' || !Number.isFinite(contadoNum) || contadoNum < 0) {
      setErrorCentral('Contá el efectivo antes de cerrar');
      return;
    }
    setCerrandoCentral(true);
    try {
      await apiFetch('/api/cierres-caja/central', {
        method: 'POST',
        body: JSON.stringify({
          contado_efectivo: contadoNum,
          observaciones: observacionesCentral.trim() ? observacionesCentral.trim() : undefined,
        }),
      });
      setContadoCentral('');
      setObservacionesCentral('');
      await cargarResumenCentral();
    } catch (err) {
      setErrorCentral(err instanceof ApiError ? err.message : 'No se pudo cerrar Central');
    } finally {
      setCerrandoCentral(false);
    }
  }

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const todas = await apiFetch<Compra[]>('/api/compras');
      const pendientes = todas.filter(
        (c) => !c.anulado && (c.estado === 'enviada' || c.estado === 'validada') && !c.descarga_confirmada_en
      );
      setCompras(pendientes);
      setValores((actual) => {
        const nuevo = { ...actual };
        for (const c of pendientes) {
          if (!nuevo[c.id]) {
            nuevo[c.id] = Object.fromEntries(c.renglones.map((r) => [r.id, r.cantidad_compra]));
          }
        }
        return nuevo;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las compras');
    } finally {
      setCargando(false);
    }
  }

  async function cargarCuentas() {
    setCargandoCuentas(true);
    setErrorCuentas('');
    try {
      const [clientes, proveedores] = await Promise.all([
        apiFetch<CuentaCliente[]>('/api/cuentas-corrientes/clientes'),
        apiFetch<CuentaProveedor[]>('/api/cuentas-corrientes/proveedores'),
      ]);
      setCuentasClientes(clientes);
      setCuentasProveedores(proveedores);
    } catch (err) {
      setErrorCuentas(err instanceof ApiError ? err.message : 'No se pudieron cargar las cuentas corrientes');
    } finally {
      setCargandoCuentas(false);
    }
  }

  async function cargarMovimientos() {
    setCargandoMovimientos(true);
    try {
      const data = await apiFetch<CajaMovimiento[]>('/api/caja/movimientos');
      setMovimientos(data);
    } catch {
      setMovimientos([]);
    } finally {
      setCargandoMovimientos(false);
    }
  }

  // C1 · Rendiciones del día — siempre hoy (la mirada de días anteriores es
  // la pestaña "Historial"); el banner de alertas de arriba usa esta misma
  // llamada, no hace falta pedirla dos veces.
  async function cargarRendiciones() {
    setCargandoRendiciones(true);
    try {
      const data = await apiFetch<RendicionesResumen>('/api/cierres-caja/rendiciones');
      setRendiciones(data);
    } catch {
      setRendiciones(null);
    } finally {
      setCargandoRendiciones(false);
    }
  }

  async function revisar(cierreId: number, estado: 'revisado' | 'observado', nota?: string) {
    setErrorRevision('');
    setGuardandoRevisionId(cierreId);
    try {
      await apiFetch(`/api/cierres-caja/${cierreId}/revisar`, {
        method: 'PUT',
        body: JSON.stringify({ estado, nota }),
      });
      setObservando(null);
      setNotaObservacion('');
      await cargarRendiciones();
    } catch (err) {
      setErrorRevision(err instanceof ApiError ? err.message : 'No se pudo guardar la revisión');
    } finally {
      setGuardandoRevisionId(null);
    }
  }

  function confirmarObservacion() {
    if (!observando?.cierre) return;
    if (!notaObservacion.trim()) {
      setErrorRevision('La nota es obligatoria para observar un cierre');
      return;
    }
    revisar(observando.cierre.id, 'observado', notaObservacion.trim());
  }

  async function cargarHistorial() {
    setCargandoHistorial(true);
    try {
      const data = await apiFetch<HistorialDia[]>('/api/cierres-caja/historial?dias=14');
      setHistorial(data);
    } catch {
      setHistorial([]);
    } finally {
      setCargandoHistorial(false);
    }
  }

  async function cargarRegistros() {
    if (sucursalRegistro === '') return;
    setCargandoRegistros(true);
    // Guarda contra respuestas fuera de orden: si el usuario cambia la
    // sucursal o la fecha mientras el pedido anterior todavía está en
    // vuelo (o el selector arranca en la sucursal por defecto y el usuario
    // ya eligió otra), la respuesta vieja no puede pisar a la nueva. Se
    // marca cuál es "el pedido vigente" antes de arrancar y, al volver, se
    // descarta cualquier respuesta que ya no sea la última pedida.
    const idPedido = ++registrosPedidoIdRef.current;
    try {
      const [v, m, g, t] = await Promise.all([
        apiFetch<VentaRegistro[]>(`/api/ventas?sucursal_id=${sucursalRegistro}&fecha=${fechaRegistro}`),
        apiFetch<MermaRegistro[]>(`/api/merma?sucursal_id=${sucursalRegistro}&fecha=${fechaRegistro}`),
        apiFetch<GastoRegistro[]>(`/api/gastos?sucursal_id=${sucursalRegistro}&desde=${fechaRegistro}&hasta=${fechaRegistro}`),
        apiFetch<TransferenciaRegistro[]>(
          `/api/transferencias?sucursal_id=${sucursalRegistro}&estado=recibida&fecha=${fechaRegistro}`
        ),
      ]);
      if (idPedido !== registrosPedidoIdRef.current) return;
      setRegistrosVentas(v);
      setRegistrosMermas(m);
      setRegistrosGastos(g);
      setRegistrosTransferencias(t);
    } catch {
      if (idPedido !== registrosPedidoIdRef.current) return;
      setRegistrosVentas([]);
      setRegistrosMermas([]);
      setRegistrosGastos([]);
      setRegistrosTransferencias([]);
    } finally {
      if (idPedido === registrosPedidoIdRef.current) setCargandoRegistros(false);
    }
  }

  // Los pedidos mayoristas van a instituciones, no a una sucursal: se listan
  // por fecha nomás, sin el filtro de sucursal de las otras cuatro pestañas.
  async function cargarPedidosEntregados() {
    try {
      const data = await apiFetch<PedidoMayoristaRegistro[]>(
        `/api/pedidos-mayoristas?estado=entregado&fecha=${fechaRegistro}`
      );
      setRegistrosPedidos(data);
    } catch {
      setRegistrosPedidos([]);
    }
  }

  useEffect(() => {
    cargar();
    cargarResumenCentral();
    cargarCuentas();
    cargarMovimientos();
    cargarRendiciones();
    apiFetch<Sucursal[]>('/api/sucursales')
      .then(setSucursales)
      .catch(() => setSucursales([]));
  }, []);

  // El Historial se pide recién al abrir esa pestaña (como "Registros del
  // día") y de nuevo cada vez que se vuelve a abrir — si no, quedaba
  // pegado a como estaba en el momento del login: marcar "revisado" una
  // rendición no le tocaba el estado de "hoy" en esta tabla hasta recargar
  // toda la página.
  useEffect(() => {
    if (tab === 'historial') cargarHistorial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (sucursalRegistro === '' && sucursalesLocal.length > 0) {
      setSucursalRegistro(sucursalesLocal[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucursalesLocal]);

  useEffect(() => {
    cargarRegistros();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucursalRegistro, fechaRegistro]);

  useEffect(() => {
    cargarPedidosEntregados();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaRegistro]);

  async function confirmarDescarga(compra: Compra) {
    setErrorGuardado('');
    setGuardandoId(compra.id);
    try {
      const renglones = compra.renglones.map((r) => ({
        id: r.id,
        cantidad_descargada: Number(valores[compra.id]?.[r.id] ?? r.cantidad_compra),
      }));
      await apiFetch(`/api/compras/${compra.id}/descarga`, {
        method: 'PUT',
        body: JSON.stringify({ renglones }),
      });
      await cargar();
    } catch (err) {
      setErrorGuardado(err instanceof ApiError ? err.message : 'No se pudo confirmar la descarga');
    } finally {
      setGuardandoId(null);
    }
  }

  const calendario = useMemo(() => {
    const filas = [
      ...cuentasClientes
        .filter((c) => c.saldo > 0)
        .map((c) => ({
          tipo: 'cliente' as const,
          id: c.cliente_id,
          nombre: c.cliente_nombre,
          saldo: c.saldo,
          vencimiento: c.vencimiento_pendiente,
          bucket: c.bucket,
        })),
      ...cuentasProveedores
        .filter((p) => p.saldo > 0)
        .map((p) => ({
          tipo: 'proveedor' as const,
          id: p.proveedor_id,
          nombre: p.proveedor_nombre,
          saldo: p.saldo,
          vencimiento: p.vencimiento_pendiente,
          bucket: p.bucket,
        })),
    ];
    return filas.sort((a, b) => {
      if (!a.vencimiento) return 1;
      if (!b.vencimiento) return -1;
      return a.vencimiento < b.vencimiento ? -1 : a.vencimiento > b.vencimiento ? 1 : 0;
    });
  }, [cuentasClientes, cuentasProveedores]);

  async function confirmarCobro() {
    if (!cobrando) return;
    const importeNum = Number(importeCobro);
    if (!importeCobro || !(importeNum > 0)) {
      setErrorCobro('El importe tiene que ser mayor a cero');
      return;
    }
    setErrorCobro('');
    setGuardandoCobro(true);
    try {
      await apiFetch(`/api/cuentas-corrientes/clientes/${cobrando.cliente_id}/cobro`, {
        method: 'POST',
        body: JSON.stringify({ importe: importeNum, medio: medioCobro }),
      });
      setCobrando(null);
      setImporteCobro('');
      setMedioCobro('efectivo');
      await Promise.all([cargarCuentas(), cargarMovimientos()]);
    } catch (err) {
      setErrorCobro(err instanceof ApiError ? err.message : 'No se pudo registrar el cobro');
    } finally {
      setGuardandoCobro(false);
    }
  }

  async function confirmarPago() {
    if (!pagando) return;
    const importeNum = Number(importePago);
    if (!importePago || !(importeNum > 0)) {
      setErrorPago('El importe tiene que ser mayor a cero');
      return;
    }
    setErrorPago('');
    setGuardandoPago(true);
    try {
      await apiFetch(`/api/cuentas-corrientes/proveedores/${pagando.proveedor_id}/pago`, {
        method: 'POST',
        body: JSON.stringify({ importe: importeNum, medio: medioPago }),
      });
      setPagando(null);
      setImportePago('');
      setMedioPago('efectivo');
      await Promise.all([cargarCuentas(), cargarMovimientos()]);
    } catch (err) {
      setErrorPago(err instanceof ApiError ? err.message : 'No se pudo registrar el pago');
    } finally {
      setGuardandoPago(false);
    }
  }

  function abrirAjuste(cuenta: CuentaCliente | CuentaProveedor, tipo: 'cliente' | 'proveedor') {
    setAjustando(
      tipo === 'cliente'
        ? { tipo: 'cliente', cuenta: cuenta as CuentaCliente }
        : { tipo: 'proveedor', cuenta: cuenta as CuentaProveedor }
    );
    setImporteAjuste('');
    setMotivoAjuste('');
    setErrorAjuste('');
  }

  async function confirmarAjuste() {
    if (!ajustando) return;
    const importeNum = Number(importeAjuste);
    if (!importeAjuste || !Number.isFinite(importeNum) || importeNum === 0) {
      setErrorAjuste('El importe no puede ser cero (usá negativo para bajar el saldo)');
      return;
    }
    if (!motivoAjuste.trim()) {
      setErrorAjuste('Contá el motivo del ajuste');
      return;
    }
    setErrorAjuste('');
    setGuardandoAjuste(true);
    try {
      const ruta =
        ajustando.tipo === 'cliente'
          ? `/api/cuentas-corrientes/clientes/${ajustando.cuenta.cliente_id}/ajuste`
          : `/api/cuentas-corrientes/proveedores/${ajustando.cuenta.proveedor_id}/ajuste`;
      await apiFetch(ruta, {
        method: 'POST',
        body: JSON.stringify({ importe: importeNum, motivo: motivoAjuste.trim() }),
      });
      setAjustando(null);
      setImporteAjuste('');
      setMotivoAjuste('');
      await cargarCuentas();
    } catch (err) {
      setErrorAjuste(err instanceof ApiError ? err.message : 'No se pudo registrar el ajuste');
    } finally {
      setGuardandoAjuste(false);
    }
  }

  async function elegirComprobante(archivo: File | undefined, destino: 'gasto' | 'retiro') {
    if (!archivo) return;
    const setProcesando = destino === 'gasto' ? setProcesandoComprobanteGasto : setProcesandoComprobanteRetiro;
    const setComprobante = destino === 'gasto' ? setComprobanteGasto : setComprobanteRetiro;
    const setErrorLocal = destino === 'gasto' ? setErrorGasto : setErrorRetiro;
    setProcesando(true);
    setErrorLocal('');
    try {
      const comprimida = await comprimirFoto(archivo);
      if (bytesDeBase64(comprimida.datos_base64) > 3 * 1024 * 1024) {
        setErrorLocal('El comprobante sigue pesando más de 3 MB, probá con otra foto');
        return;
      }
      setComprobante(comprimida);
    } catch {
      setErrorLocal('No se pudo procesar la foto del comprobante');
    } finally {
      setProcesando(false);
    }
  }

  async function registrarGasto(e: FormEvent) {
    e.preventDefault();
    setErrorGasto('');
    setAvisoGasto('');
    const importeNum = Number(importeGasto);
    if (!importeGasto || !(importeNum > 0)) {
      setErrorGasto('El importe tiene que ser mayor a cero');
      return;
    }
    setGuardandoGasto(true);
    try {
      await apiFetch('/api/gastos', {
        method: 'POST',
        body: JSON.stringify({
          tipo: 'variable',
          categoria: categoriaGasto,
          importe: importeNum,
          descripcion: descripcionGasto.trim() || null,
          sucursal_id: sucursalGasto === '' ? null : sucursalGasto,
          comprobante: comprobanteGasto,
        }),
      });
      setAvisoGasto('Gasto registrado');
      setImporteGasto('');
      setDescripcionGasto('');
      setSucursalGasto('');
      setComprobanteGasto(null);
      setCategoriaGasto('otro');
      await cargarMovimientos();
    } catch (err) {
      setErrorGasto(err instanceof ApiError ? err.message : 'No se pudo registrar el gasto');
    } finally {
      setGuardandoGasto(false);
    }
  }

  async function registrarRetiro(e: FormEvent) {
    e.preventDefault();
    setErrorRetiro('');
    setAvisoRetiro('');
    const importeNum = Number(importeRetiro);
    if (!importeRetiro || !(importeNum > 0)) {
      setErrorRetiro('El importe tiene que ser mayor a cero');
      return;
    }
    setGuardandoRetiro(true);
    try {
      await apiFetch('/api/caja/retiro', {
        method: 'POST',
        body: JSON.stringify({
          importe: importeNum,
          medio: medioRetiro,
          descripcion: descripcionRetiro.trim() || null,
          comprobante: comprobanteRetiro,
        }),
      });
      setAvisoRetiro('Retiro registrado');
      setImporteRetiro('');
      setDescripcionRetiro('');
      setComprobanteRetiro(null);
      setMedioRetiro('efectivo');
      await cargarMovimientos();
    } catch (err) {
      setErrorRetiro(err instanceof ApiError ? err.message : 'No se pudo registrar el retiro');
    } finally {
      setGuardandoRetiro(false);
    }
  }

  async function verComprobante(id: number) {
    try {
      const url = await apiFetchBlob(`/api/adjuntos/${id}`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      // silencioso: no interrumpe el resto de la pantalla
    }
  }

  if (!usuario) return null;

  return (
    <SueloOscuro>
      <BarraSuperior titulo="Caja general" />
      {/* C1: /caja pasa a suelo oscuro, mismo layout que el Tablero (Dueño/
          Admin entran acá desde el ítem "Caja general" del menú, no a una
          copia) — `.caja-general` en global.css se encarga de oscurecer
          `.panel-seccion` y compañía sin repetir el estilo en cada línea. */}
      <main className="contenido contenido--ancho caja-general">
        {(usuario.rol === 'dueno' || usuario.rol === 'admin') && (
          <Link to="/tablero" className="caja-general__volver">
            ← Volver al tablero
          </Link>
        )}

        <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--rojo)' }}>
          <h2>Alertas</h2>
          {cargandoRendiciones && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
          {!cargandoRendiciones && rendiciones && (
            <div className="alertas-lista">
              {rendiciones.sucursales_sin_cerrar.length === 0 && rendiciones.diferencias_criticas.length === 0 && (
                <div className="alerta-item alerta-item--ok">
                  Todas las sucursales cerraron caja hoy, sin diferencias por encima del umbral (
                  {formatearPesos(rendiciones.umbral_diferencia)}).
                </div>
              )}
              {rendiciones.sucursales_sin_cerrar.map((n) => (
                <div key={`sc-${n}`} className="alerta-item">
                  {n} todavía no cerró caja hoy.
                </div>
              ))}
              {rendiciones.diferencias_criticas.map((d) => (
                <div key={`dc-${d.sucursal_nombre}`} className="alerta-item">
                  {d.sucursal_nombre}: diferencia de {formatearPesos(d.diferencia)}, por encima del umbral.
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="tablero-subtabs">
          <button
            type="button"
            className={`tablero-subtabs__item${tab === 'rendiciones' ? ' tablero-subtabs__item--activo' : ''}`}
            onClick={() => setTab('rendiciones')}
          >
            Rendiciones del día
          </button>
          <button
            type="button"
            className={`tablero-subtabs__item${tab === 'registros' ? ' tablero-subtabs__item--activo' : ''}`}
            onClick={() => setTab('registros')}
          >
            Registros del día
          </button>
          <button
            type="button"
            className={`tablero-subtabs__item${tab === 'central' ? ' tablero-subtabs__item--activo' : ''}`}
            onClick={() => setTab('central')}
          >
            Caja Central
          </button>
          <button
            type="button"
            className={`tablero-subtabs__item${tab === 'historial' ? ' tablero-subtabs__item--activo' : ''}`}
            onClick={() => setTab('historial')}
          >
            Historial
          </button>
        </div>

        {/* (a) Rendiciones del día ------------------------------------------- */}
        {tab === 'rendiciones' && (
          <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
            <h2>Rendiciones del día</h2>
            {cargandoRendiciones && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {errorRevision && <p className="texto-error">{errorRevision}</p>}
            {!cargandoRendiciones && rendiciones?.sucursales.length === 0 && (
              <p className="compra__sin-datos">No hay sucursales locales configuradas.</p>
            )}
            {!cargandoRendiciones &&
              rendiciones?.sucursales.map((s) => (
                <div key={s.sucursal_id} style={{ marginBottom: 22, paddingBottom: 18, borderBottom: '1px solid var(--dlinea)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--dtinta)', fontFamily: 'var(--display)' }}>{s.sucursal_nombre}</strong>
                    <span className={`badge-estado badge-estado--${s.estado}`}>{ETIQUETA_ESTADO_RENDICION[s.estado]}</span>
                  </div>

                  {!s.cierre && <p className="compra__sin-datos">Todavía no cerró la sucursal.</p>}

                  {s.cierre && (
                    <>
                      <p style={{ color: 'var(--dtinta2)', marginTop: 8 }}>
                        Esperado {formatearPesos(s.cierre.esperado_efectivo)} · Contado{' '}
                        {formatearPesos(s.cierre.contado_efectivo)} · Diferencia{' '}
                        <span
                          style={{
                            color: Number(s.cierre.diferencia) === 0 ? 'var(--ok)' : 'var(--critico)',
                            fontWeight: 700,
                          }}
                        >
                          {formatearPesos(s.cierre.diferencia)}
                        </span>{' '}
                        · cerrado por {s.cierre.usuario_nombre} ({formatoFecha(s.cierre.creado_en)})
                      </p>
                      {s.cierre.nota_observacion && (
                        <p className="texto-error">Observado: "{s.cierre.nota_observacion}"</p>
                      )}
                      <div style={{ display: 'flex', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-principal"
                          onClick={() => revisar(s.cierre!.id, 'revisado')}
                          disabled={guardandoRevisionId === s.cierre.id}
                        >
                          {guardandoRevisionId === s.cierre.id ? 'Guardando…' : 'Marcar revisado'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secundario"
                          onClick={() => {
                            setObservando(s);
                            setNotaObservacion('');
                            setErrorRevision('');
                          }}
                          disabled={guardandoRevisionId === s.cierre.id}
                        >
                          Observar
                        </button>
                      </div>

                      {s.historial_anterior.length > 0 && (
                        <div style={{ marginTop: 14 }}>
                          <h3 style={{ fontSize: '0.95rem' }}>
                            Historial de conteos anteriores ({s.historial_anterior.length})
                          </h3>
                          {s.historial_anterior.map((h) => (
                            <p key={h.id} style={{ color: 'var(--dtinta2)', fontSize: '0.9rem' }}>
                              {formatoFecha(h.creado_en)} — {h.usuario_nombre}: esperado{' '}
                              {formatearPesos(h.esperado_efectivo)}, contado {formatearPesos(h.contado_efectivo)},
                              diferencia {formatearPesos(h.diferencia)}
                              {h.revision?.estado === 'observado' && ` — Observado: "${h.revision.nota}"`}
                              {h.revision?.estado === 'revisado' && ' — Revisado'}
                            </p>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
          </div>
        )}

        {/* (b) Registros del día ---------------------------------------------- */}
        {tab === 'registros' && (
          <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
            <h2>Registros del día</h2>
            <div className="filtros-tablero">
              <Selector
                value={sucursalRegistro}
                onChange={(e) => setSucursalRegistro(e.target.value === '' ? '' : Number(e.target.value))}
              >
                {sucursalesLocal.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.nombre}
                  </option>
                ))}
              </Selector>
              <input
                className="input-oscuro"
                type="date"
                value={fechaRegistro}
                onChange={(e) => setFechaRegistro(e.target.value)}
              />
            </div>

            <div className="tablero-subtabs">
              {(Object.keys(ETIQUETA_SUBTAB_REGISTRO) as SubtabRegistro[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`tablero-subtabs__item${subtabRegistro === k ? ' tablero-subtabs__item--activo' : ''}`}
                  onClick={() => setSubtabRegistro(k)}
                >
                  {ETIQUETA_SUBTAB_REGISTRO[k]}
                </button>
              ))}
            </div>

            {cargandoRegistros && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}

            {!cargandoRegistros && subtabRegistro === 'ventas' && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Número</th>
                      <th>Hora</th>
                      <th>Vendedora</th>
                      <th>Cliente</th>
                      <th>Medio</th>
                      <th>Total</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {registrosVentas.map((v) => (
                      <tr key={v.id} className={v.anulado ? 'fila-inactiva' : ''}>
                        <td>{v.numero}</td>
                        <td>{formatoFecha(v.fecha_hora)}</td>
                        <td>{v.vendedora_nombre}</td>
                        <td>{v.cliente_nombre ?? 'Sin cliente'}</td>
                        <td>{ETIQUETA_MEDIO[v.medio_pago] ?? v.medio_pago}</td>
                        <td className="celda-precio">{formatearPesos(v.total)}</td>
                        <td>
                          {v.anulado ? (
                            <span className="badge-estado badge-estado--anulada">Anulada</span>
                          ) : (
                            <span className="badge-estado badge-estado--validada">Vigente</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {registrosVentas.length === 0 && (
                      <tr>
                        <td colSpan={7}>Sin ventas ese día.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {!cargandoRegistros && subtabRegistro === 'mermas' && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th>Cantidad</th>
                      <th>Motivo</th>
                      <th>Cargado por</th>
                      <th>Hora</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {registrosMermas.map((m) => (
                      <tr key={m.id}>
                        <td>{m.producto_nombre}</td>
                        <td>
                          {formatoNumero(m.cantidad)} {m.unidad_venta}
                        </td>
                        <td>{ETIQUETA_MOTIVO_MERMA[m.motivo] ?? m.motivo}</td>
                        <td>{m.cargado_por_nombre}</td>
                        <td>{formatoFecha(m.fecha_hora)}</td>
                        <td>
                          <span className={`badge-estado badge-estado--${m.estado}`}>
                            {ETIQUETA_ESTADO_MERMA[m.estado] ?? m.estado}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {registrosMermas.length === 0 && (
                      <tr>
                        <td colSpan={6}>Sin merma ese día.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {!cargandoRegistros && subtabRegistro === 'gastos' && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Tipo</th>
                      <th>Categoría</th>
                      <th>Importe</th>
                      <th>Descripción</th>
                      <th>Cargado por</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {registrosGastos.map((g) => (
                      <tr key={g.id} className={g.anulado ? 'fila-inactiva' : ''}>
                        <td>{formatoFechaVencimiento(g.fecha)}</td>
                        <td>{g.tipo === 'general' ? 'General' : 'Variable'}</td>
                        <td>{ETIQUETA_CATEGORIA_MOV[g.categoria] ?? g.categoria}</td>
                        <td className="celda-precio">{formatearPesos(g.importe)}</td>
                        <td>{g.descripcion ?? '—'}</td>
                        <td>{g.cargado_por_nombre}</td>
                        <td>
                          {g.anulado ? (
                            <span className="badge-estado badge-estado--anulada">Anulado</span>
                          ) : (
                            <span className="badge-estado badge-estado--validada">Vigente</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {registrosGastos.length === 0 && (
                      <tr>
                        <td colSpan={7}>Sin gastos ese día.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {!cargandoRegistros && subtabRegistro === 'transferencias' && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Destino</th>
                      <th>Pedido</th>
                      <th>Recibida por</th>
                      <th>Fecha recepción</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {registrosTransferencias.map((t) => (
                      <tr key={t.id}>
                        <td>{t.destino_nombre}</td>
                        <td>{t.pedido_numero ?? '—'}</td>
                        <td>{t.recibida_por_nombre ?? '—'}</td>
                        <td>{t.fecha_recepcion ? formatoFecha(t.fecha_recepcion) : '—'}</td>
                        <td>
                          <span className={`badge-estado badge-estado--${t.estado}`}>{t.estado}</span>
                        </td>
                      </tr>
                    ))}
                    {registrosTransferencias.length === 0 && (
                      <tr>
                        <td colSpan={5}>Sin transferencias recibidas ese día.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {subtabRegistro === 'pedidos_mayoristas' && (
              <>
                <p className="compra__sin-datos">
                  Los pedidos mayoristas van a instituciones, no a una sucursal: se muestran todos los entregados ese
                  día, sin el filtro de sucursal de arriba.
                </p>
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Número</th>
                        <th>Institución</th>
                        <th>Entrega</th>
                        <th>Total</th>
                        <th>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {registrosPedidos.map((p) => (
                        <tr key={p.id}>
                          <td>{p.numero}</td>
                          <td>{p.cliente_nombre}</td>
                          <td>{p.fecha_entrega ? formatoFechaVencimiento(p.fecha_entrega) : '—'}</td>
                          <td className="celda-precio">{p.total ? formatearPesos(p.total) : '—'}</td>
                          <td>
                            <span className="badge-estado badge-estado--entregado">Entregado</span>
                          </td>
                        </tr>
                      ))}
                      {registrosPedidos.length === 0 && (
                        <tr>
                          <td colSpan={5}>Sin pedidos mayoristas entregados ese día.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* (c) Caja Central: S3 (bajó del camión) + S7 (cierre de Central) +
            S9 (cuentas corrientes, gastos, retiros, movimientos) — la
            pantalla que ya existía antes de C1, sin tocar su lógica. */}
        {tab === 'central' && (
          <>
            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Bajó del camión</h2>

              {cargando && <p>Cargando…</p>}
              {error && <p className="texto-error">{error}</p>}

              {!cargando && !error && compras.length === 0 && (
                <p className="compra__sin-datos">No hay compras esperando confirmar descarga.</p>
              )}

              {!cargando &&
                !error &&
                compras.map((c) => (
                  <div key={c.id} style={{ marginBottom: 20 }}>
                    <p>
                      <strong>{c.proveedor_nombre}</strong> — {ETIQUETA_MERCADO[c.mercado] ?? c.mercado} · camionero:{' '}
                      {c.camionero_nombre}
                    </p>
                    {c.renglones.map((r) => {
                      const valor = valores[c.id]?.[r.id] ?? r.cantidad_compra;
                      const difiere = Number(valor) !== Number(r.cantidad_compra);
                      return (
                        <div key={r.id} className="descarga__renglon">
                          <div className="descarga__renglon-info">
                            <strong>{r.producto_nombre}</strong>
                            <span>
                              Cargado: {formatoNumero(r.cantidad_compra)} {r.unidad_compra}
                            </span>
                            {difiere && (
                              <span className="diferencia-aviso">
                                Diferencia con lo cargado: {formatoNumero(Number(valor) - Number(r.cantidad_compra))}{' '}
                                {r.unidad_compra}
                              </span>
                            )}
                          </div>
                          <input
                            className="descarga__input"
                            type="number"
                            step="0.01"
                            min="0"
                            value={valor}
                            onChange={(e) =>
                              setValores((actual) => ({
                                ...actual,
                                [c.id]: { ...actual[c.id], [r.id]: e.target.value },
                              }))
                            }
                          />
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      className="btn btn-principal btn-xl"
                      onClick={() => confirmarDescarga(c)}
                      disabled={guardandoId === c.id}
                      style={{ marginTop: 12 }}
                    >
                      {guardandoId === c.id ? 'Confirmando…' : 'Confirmar descarga'}
                    </button>
                  </div>
                ))}

              {errorGuardado && <p className="texto-error">{errorGuardado}</p>}
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Cuentas a cobrar (instituciones)</h2>
              {cargandoCuentas && <p>Cargando…</p>}
              {errorCuentas && <p className="texto-error">{errorCuentas}</p>}
              {!cargandoCuentas && !errorCuentas && (
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Institución</th>
                        <th>Saldo</th>
                        <th>Vencimiento</th>
                        <th>Antigüedad</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {cuentasClientes
                        .filter((c) => c.saldo > 0)
                        .map((c) => {
                          const colores = colorBucket(c.bucket);
                          return (
                            <tr key={c.cliente_id}>
                              <td>{c.cliente_nombre}</td>
                              <td className="celda-precio">{formatearPesos(c.saldo)}</td>
                              <td>
                                {c.vencimiento_pendiente ? formatoFechaVencimiento(c.vencimiento_pendiente) : '—'}
                              </td>
                              <td>
                                {c.bucket && (
                                  <span
                                    className="badge-estado"
                                    style={{ background: colores.fondo, color: colores.letra }}
                                  >
                                    {ETIQUETA_BUCKET[c.bucket]}
                                  </span>
                                )}
                              </td>
                              <td className="tabla__acciones">
                                <button type="button" className="btn btn-secundario" onClick={() => setCobrando(c)}>
                                  Cobrar
                                </button>
                                <button type="button" className="btn btn-secundario" onClick={() => abrirAjuste(c, 'cliente')}>
                                  Ajuste
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      {cuentasClientes.filter((c) => c.saldo > 0).length === 0 && (
                        <tr>
                          <td colSpan={5}>No hay instituciones con deuda pendiente.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Cuentas a pagar (proveedores)</h2>
              {cargandoCuentas && <p>Cargando…</p>}
              {!cargandoCuentas && !errorCuentas && (
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Proveedor</th>
                        <th>Mercado</th>
                        <th>Saldo</th>
                        <th>Vencimiento</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {cuentasProveedores
                        .filter((p) => p.saldo > 0)
                        .map((p) => (
                          <tr key={p.proveedor_id}>
                            <td>{p.proveedor_nombre}</td>
                            <td>{ETIQUETA_MERCADO[p.mercado] ?? p.mercado}</td>
                            <td className="celda-precio">{formatearPesos(p.saldo)}</td>
                            <td>{p.vencimiento_pendiente ? formatoFechaVencimiento(p.vencimiento_pendiente) : '—'}</td>
                            <td className="tabla__acciones">
                              <button type="button" className="btn btn-secundario" onClick={() => setPagando(p)}>
                                Pagar
                              </button>
                              <button type="button" className="btn btn-secundario" onClick={() => abrirAjuste(p, 'proveedor')}>
                                Ajuste
                              </button>
                            </td>
                          </tr>
                        ))}
                      {cuentasProveedores.filter((p) => p.saldo > 0).length === 0 && (
                        <tr>
                          <td colSpan={5}>No hay proveedores con deuda pendiente.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Calendario de vencimientos</h2>
              {!cargandoCuentas && calendario.length === 0 && <p>No hay deuda pendiente, ni a cobrar ni a pagar.</p>}
              {!cargandoCuentas && calendario.length > 0 && (
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Quién</th>
                        <th>Tipo</th>
                        <th>Vencimiento</th>
                        <th>Saldo</th>
                        <th>Antigüedad</th>
                      </tr>
                    </thead>
                    <tbody>
                      {calendario.map((f) => {
                        const colores = colorBucket(f.bucket);
                        return (
                          <tr key={`${f.tipo}-${f.id}`}>
                            <td>{f.nombre}</td>
                            <td>{f.tipo === 'cliente' ? 'A cobrar' : 'A pagar'}</td>
                            <td>{f.vencimiento ? formatoFechaVencimiento(f.vencimiento) : '—'}</td>
                            <td className="celda-precio">{formatearPesos(f.saldo)}</td>
                            <td>
                              {f.bucket && (
                                <span
                                  className="badge-estado"
                                  style={{ background: colores.fondo, color: colores.letra }}
                                >
                                  {ETIQUETA_BUCKET[f.bucket]}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Gastos</h2>
              <form className="form-panel form-panel--dos-columnas" onSubmit={registrarGasto}>
                <label>
                  Categoría
                  <Selector
                    value={categoriaGasto}
                    onChange={(e) => setCategoriaGasto(e.target.value as (typeof CATEGORIAS_GASTO)[number])}
                  >
                    {CATEGORIAS_GASTO.map((c) => (
                      <option key={c} value={c}>
                        {ETIQUETA_CATEGORIA_MOV[c] ?? c}
                      </option>
                    ))}
                  </Selector>
                </label>
                <label>
                  Importe
                  <input
                    className="input-celda"
                    type="number"
                    step="0.01"
                    min="0"
                    value={importeGasto}
                    onChange={(e) => setImporteGasto(e.target.value)}
                  />
                </label>
                <label>
                  Sucursal (opcional — vacío = general)
                  <Selector
                    value={sucursalGasto}
                    onChange={(e) => setSucursalGasto(e.target.value === '' ? '' : Number(e.target.value))}
                  >
                    <option value="">General del negocio</option>
                    {sucursales.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.nombre}
                      </option>
                    ))}
                  </Selector>
                </label>
                <label>
                  Descripción (opcional)
                  <input
                    className="input-celda"
                    type="text"
                    value={descripcionGasto}
                    onChange={(e) => setDescripcionGasto(e.target.value)}
                  />
                </label>
                <label className="form-panel__ancho">
                  Comprobante (opcional)
                  <input type="file" accept="image/*" onChange={(e) => elegirComprobante(e.target.files?.[0], 'gasto')} />
                </label>
                {procesandoComprobanteGasto && <p className="form-panel__ancho">Procesando comprobante…</p>}
                {comprobanteGasto && (
                  <p className="form-panel__ancho">
                    Comprobante listo: {comprobanteGasto.nombre}{' '}
                    <button type="button" className="btn btn-secundario" onClick={() => setComprobanteGasto(null)}>
                      Sacar
                    </button>
                  </p>
                )}
                {errorGasto && <p className="texto-error">{errorGasto}</p>}
                {avisoGasto && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoGasto}</p>}
                <div className="form-panel__acciones">
                  <button type="submit" className="btn btn-principal btn-xl" disabled={guardandoGasto}>
                    {guardandoGasto ? 'Registrando…' : 'Registrar gasto'}
                  </button>
                </div>
              </form>
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Retiros del dueño</h2>
              <form className="form-panel form-panel--dos-columnas" onSubmit={registrarRetiro}>
                <label>
                  Importe
                  <input
                    className="input-celda"
                    type="number"
                    step="0.01"
                    min="0"
                    value={importeRetiro}
                    onChange={(e) => setImporteRetiro(e.target.value)}
                  />
                </label>
                <label>
                  Medio
                  <Selector value={medioRetiro} onChange={(e) => setMedioRetiro(e.target.value as Medio)}>
                    {(['efectivo', 'transferencia', 'tarjeta', 'qr'] as Medio[]).map((m) => (
                      <option key={m} value={m}>
                        {ETIQUETA_MEDIO[m]}
                      </option>
                    ))}
                  </Selector>
                </label>
                <label className="form-panel__ancho">
                  Descripción (opcional)
                  <input
                    className="input-celda"
                    type="text"
                    value={descripcionRetiro}
                    onChange={(e) => setDescripcionRetiro(e.target.value)}
                  />
                </label>
                <label className="form-panel__ancho">
                  Comprobante (opcional)
                  <input type="file" accept="image/*" onChange={(e) => elegirComprobante(e.target.files?.[0], 'retiro')} />
                </label>
                {procesandoComprobanteRetiro && <p className="form-panel__ancho">Procesando comprobante…</p>}
                {comprobanteRetiro && (
                  <p className="form-panel__ancho">
                    Comprobante listo: {comprobanteRetiro.nombre}{' '}
                    <button type="button" className="btn btn-secundario" onClick={() => setComprobanteRetiro(null)}>
                      Sacar
                    </button>
                  </p>
                )}
                {errorRetiro && <p className="texto-error">{errorRetiro}</p>}
                {avisoRetiro && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoRetiro}</p>}
                <div className="form-panel__acciones">
                  <button type="submit" className="btn btn-principal btn-xl" disabled={guardandoRetiro}>
                    {guardandoRetiro ? 'Registrando…' : 'Registrar retiro'}
                  </button>
                </div>
              </form>
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Movimientos de caja</h2>
              {cargandoMovimientos && <p>Cargando…</p>}
              {!cargandoMovimientos && (
                <div className="tabla-scroll">
                  <table className="tabla-numeros tabla-numeros--compacta">
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Tipo</th>
                        <th>Categoría</th>
                        <th>Medio</th>
                        <th>Importe</th>
                        <th>Usuario</th>
                        <th>Comprobante</th>
                        <th>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movimientos.map((m) => (
                        <tr key={m.id} className={m.anulado ? 'fila-inactiva' : ''}>
                          <td>{formatoFecha(m.fecha_hora)}</td>
                          <td>{m.tipo === 'ingreso' ? 'Ingreso' : 'Egreso'}</td>
                          <td>{ETIQUETA_CATEGORIA_MOV[m.categoria] ?? m.categoria}</td>
                          <td>{m.medio ? ETIQUETA_MEDIO[m.medio] ?? m.medio : '—'}</td>
                          <td className="celda-precio">{formatearPesos(m.importe)}</td>
                          <td>{m.usuario_nombre}</td>
                          <td>
                            {m.comprobante_adjunto_id ? (
                              <button
                                type="button"
                                className="btn btn-secundario"
                                onClick={() => verComprobante(m.comprobante_adjunto_id!)}
                              >
                                Ver
                              </button>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            {m.anulado ? (
                              <span className="badge-estado badge-estado--anulada">Anulado</span>
                            ) : (
                              <span className="badge-estado badge-estado--validada">Vigente</span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {movimientos.length === 0 && (
                        <tr>
                          <td colSpan={8}>Todavía no hay movimientos de caja.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
              <h2>Cierre de Central</h2>

              {cargandoCentral && <p>Cargando…</p>}

              {!cargandoCentral && resumenCentral && (
                <>
                  {resumenCentral.sucursales_sin_cerrar.length > 0 && (
                    <p className="texto-error">
                      Todavía no cerraron hoy: {resumenCentral.sucursales_sin_cerrar.join(', ')}.
                    </p>
                  )}

                  <h3 style={{ marginTop: 0 }}>Sucursales de hoy</h3>
                  {resumenCentral.sucursales.map((s) => (
                    <div key={s.sucursal_id} className="merma-fila">
                      <div className="merma-fila__info">
                        <strong>{s.sucursal_nombre}</strong>
                        {s.cierre ? (
                          <span>
                            Esperado {formatearPesos(s.cierre.esperado_efectivo)} · Contado{' '}
                            {formatearPesos(s.cierre.contado_efectivo)} · Diferencia{' '}
                            <span
                              style={{
                                color: Number(s.cierre.diferencia) === 0 ? 'var(--ok)' : 'var(--critico)',
                                fontWeight: 700,
                              }}
                            >
                              {formatearPesos(s.cierre.diferencia)}
                            </span>
                          </span>
                        ) : (
                          <span className="texto-error">Sin cerrar</span>
                        )}
                      </div>
                    </div>
                  ))}

                  {resumenCentral.cierre_central && (
                    <>
                      <h3>Central cerrada hoy</h3>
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
                                {formatearPesos(resumenCentral.cierre_central.esperado_efectivo)}
                              </td>
                              <td className="celda-precio">
                                {formatearPesos(resumenCentral.cierre_central.contado_efectivo)}
                              </td>
                              <td
                                className="celda-precio"
                                style={{
                                  color:
                                    Number(resumenCentral.cierre_central.diferencia) === 0
                                      ? 'var(--ok)'
                                      : 'var(--critico)',
                                  fontWeight: 700,
                                }}
                              >
                                {formatearPesos(resumenCentral.cierre_central.diferencia)}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>

                      {/* F3 [#11]/[#41]: conteos anteriores de hoy, si ya se
                          corrigió Central una vez — nunca se pierde ninguno. */}
                      {resumenCentral.historial_central.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <p style={{ fontWeight: 700, color: 'var(--dtinta2)' }}>
                            Conteos anteriores de hoy ({resumenCentral.historial_central.length}):
                          </p>
                          {resumenCentral.historial_central.map((h) => (
                            <p key={h.id} style={{ color: 'var(--dtinta3)', fontSize: '0.9rem' }}>
                              {formatoFecha(h.creado_en)}: esperado {formatearPesos(h.esperado_efectivo)}, contado{' '}
                              {formatearPesos(h.contado_efectivo)}, diferencia {formatearPesos(h.diferencia)}
                            </p>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {/* F3 [#11]/[#41]: se puede volver a cerrar Central el
                      mismo día (nunca un día anterior, la API lo bloquea) —
                      "Recontar y corregir" en vez de "Cerrar Central". Esta
                      pantalla siempre pide el resumen de HOY, así que si hay
                      un cierre_central acá siempre es corregible. */}
                  <>
                    <label style={{ display: 'block', marginTop: 14 }}>
                      Efectivo contado (lo que llegó de todas las sucursales)
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        className="input-celda"
                        style={{ display: 'block', marginTop: 4 }}
                        value={contadoCentral}
                        onChange={(e) => setContadoCentral(e.target.value)}
                      />
                    </label>
                    <label style={{ display: 'block', marginTop: 10, fontWeight: 700, color: 'var(--dtinta2)' }}>
                      Observaciones (opcional)
                      <textarea
                        className="compra__textarea"
                        placeholder="Notas del cierre…"
                        value={observacionesCentral}
                        onChange={(e) => setObservacionesCentral(e.target.value)}
                      />
                    </label>
                    {errorCentral && <p className="texto-error">{errorCentral}</p>}
                    <button
                      type="button"
                      className="btn btn-principal btn-xl"
                      style={{ marginTop: 12 }}
                      onClick={cerrarCentral}
                      disabled={cerrandoCentral}
                    >
                      {cerrandoCentral
                        ? 'Guardando…'
                        : resumenCentral.cierre_central
                          ? 'Recontar y corregir'
                          : 'Cerrar Central'}
                    </button>
                  </>
                </>
              )}
            </div>
          </>
        )}

        {/* (d) Historial -------------------------------------------------------- */}
        {tab === 'historial' && (
          <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
            <h2>Historial (últimos 14 días)</h2>
            {cargandoHistorial && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {!cargandoHistorial && historial.length === 0 && (
              <p className="compra__sin-datos">Sin datos todavía.</p>
            )}
            {!cargandoHistorial && historial.length > 0 && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      {historial[0].sucursales.map((s) => (
                        <th key={s.sucursal_id}>{s.sucursal_nombre}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {historial.map((d) => (
                      <tr key={d.fecha}>
                        <td>{formatoFechaVencimiento(d.fecha)}</td>
                        {d.sucursales.map((s) => (
                          <td key={s.sucursal_id}>
                            <span className={`badge-estado badge-estado--${s.estado}`}>
                              {ETIQUETA_ESTADO_RENDICION[s.estado]}
                            </span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </main>

      {observando && (
        <Modal
          titulo={`Observar el cierre de ${observando.sucursal_nombre}`}
          onCerrar={() => {
            setObservando(null);
            setNotaObservacion('');
          }}
        >
          <div className="form-panel">
            <p>
              Esta nota le va a aparecer a la Encargada de {observando.sucursal_nombre}, que va a poder recontar y
              corregir el cierre.
            </p>
            <label>
              Nota (obligatoria)
              <textarea
                className="compra__textarea"
                autoFocus
                placeholder='Qué está mal, p. ej. "faltan 500"…'
                value={notaObservacion}
                onChange={(e) => setNotaObservacion(e.target.value)}
              />
            </label>
            {errorRevision && <p className="texto-error">{errorRevision}</p>}
            <div className="form-panel__acciones">
              <button
                type="button"
                className="btn btn-secundario"
                onClick={() => {
                  setObservando(null);
                  setNotaObservacion('');
                }}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-principal"
                onClick={confirmarObservacion}
                disabled={guardandoRevisionId === observando.cierre?.id}
              >
                {guardandoRevisionId === observando.cierre?.id ? 'Guardando…' : 'Confirmar observación'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {cobrando && (
        <Modal titulo={`Cobrar a ${cobrando.cliente_nombre}`} onCerrar={() => setCobrando(null)}>
          <div className="form-panel">
            <p>Deuda actual: {formatearPesos(cobrando.saldo)}</p>
            <label>
              Importe cobrado
              <input
                className="input-celda"
                type="number"
                step="0.01"
                min="0"
                autoFocus
                value={importeCobro}
                onChange={(e) => setImporteCobro(e.target.value)}
              />
            </label>
            <label>
              Medio
              <Selector value={medioCobro} onChange={(e) => setMedioCobro(e.target.value as Medio)}>
                {(['efectivo', 'transferencia', 'tarjeta', 'qr'] as Medio[]).map((m) => (
                  <option key={m} value={m}>
                    {ETIQUETA_MEDIO[m]}
                  </option>
                ))}
              </Selector>
            </label>
            {errorCobro && <p className="texto-error">{errorCobro}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setCobrando(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-principal" onClick={confirmarCobro} disabled={guardandoCobro}>
                {guardandoCobro ? 'Registrando…' : 'Confirmar cobro'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {pagando && (
        <Modal titulo={`Pagar a ${pagando.proveedor_nombre}`} onCerrar={() => setPagando(null)}>
          <div className="form-panel">
            <p>Deuda actual: {formatearPesos(pagando.saldo)}</p>
            <label>
              Importe pagado
              <input
                className="input-celda"
                type="number"
                step="0.01"
                min="0"
                autoFocus
                value={importePago}
                onChange={(e) => setImportePago(e.target.value)}
              />
            </label>
            <label>
              Medio
              <Selector value={medioPago} onChange={(e) => setMedioPago(e.target.value as Medio)}>
                {(['efectivo', 'transferencia', 'tarjeta', 'qr'] as Medio[]).map((m) => (
                  <option key={m} value={m}>
                    {ETIQUETA_MEDIO[m]}
                  </option>
                ))}
              </Selector>
            </label>
            {errorPago && <p className="texto-error">{errorPago}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setPagando(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-principal" onClick={confirmarPago} disabled={guardandoPago}>
                {guardandoPago ? 'Registrando…' : 'Confirmar pago'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {ajustando && (
        <Modal
          titulo={`Ajuste — ${ajustando.tipo === 'cliente' ? ajustando.cuenta.cliente_nombre : ajustando.cuenta.proveedor_nombre}`}
          onCerrar={() => setAjustando(null)}
        >
          <div className="form-panel">
            <p>Saldo actual: {formatearPesos(ajustando.cuenta.saldo)}</p>
            <label>
              Importe del ajuste (negativo para bajar el saldo, positivo para subirlo)
              <input
                className="input-celda"
                type="number"
                step="0.01"
                autoFocus
                value={importeAjuste}
                onChange={(e) => setImporteAjuste(e.target.value)}
              />
            </label>
            <label>
              Motivo
              <input value={motivoAjuste} onChange={(e) => setMotivoAjuste(e.target.value)} />
            </label>
            {errorAjuste && <p className="texto-error">{errorAjuste}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setAjustando(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-principal" onClick={confirmarAjuste} disabled={guardandoAjuste}>
                {guardandoAjuste ? 'Registrando…' : 'Confirmar ajuste'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </SueloOscuro>
  );
}
