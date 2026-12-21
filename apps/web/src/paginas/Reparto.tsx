import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { BarraSuperior } from '../componentes/BarraSuperior';
import { EntregasMayoristas } from '../componentes/EntregasMayoristas';
import { RecepcionTransferencias } from '../componentes/RecepcionTransferencias';
import { useAuth } from '../auth/AuthContext';
import { COLOR_ROL } from '../auth/roles';
import { SueloClaro } from '../layouts/SueloClaro';
import {
  encolarCarga,
  iniciarSincronizacionAutomaticaReparto,
  listarCargasPendientes,
  sincronizarCargas,
} from '../offline/reparto';
import { formatoFecha, formatoNumero } from '../utilidades/formato';

interface Renglon {
  id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_bultos: string | null;
  cantidad_enviada: string;
}

interface Transferencia {
  id: number;
  pedido_numero: string | null;
  destino_nombre: string;
  estado: 'cargada' | 'en_transito' | 'recibida';
  creado_en: string;
  renglones: Renglon[];
}

const ETIQUETA_ESTADO: Record<Transferencia['estado'], string> = {
  cargada: 'Por cargar',
  en_transito: 'En camino',
  recibida: 'Entregada',
};

const CLAVE_CACHE = 'verduleria_cache_entregas';

function guardarCache(datos: unknown) {
  try {
    localStorage.setItem(CLAVE_CACHE, JSON.stringify(datos));
  } catch {
    // Sin espacio o navegación privada: no es crítico, se vuelve a pedir online.
  }
}

function leerCache(): Transferencia[] {
  try {
    const guardado = localStorage.getItem(CLAVE_CACHE);
    return guardado ? (JSON.parse(guardado) as Transferencia[]) : [];
  } catch {
    return [];
  }
}

function esHoy(iso: string): boolean {
  return new Date(iso).toDateString() === new Date().toDateString();
}

export default function Reparto() {
  const { usuario } = useAuth();

  const [enLinea, setEnLinea] = useState(navigator.onLine);
  const [entregas, setEntregas] = useState<Transferencia[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [pendientesCarga, setPendientesCarga] = useState<Set<number>>(new Set());
  const [confirmandoId, setConfirmandoId] = useState<number | null>(null);
  // F4 [#15]: sube en cada vuelta del ciclo de sync (cargas de transferencia
  // + entregas mayoristas, mismo backoff) para que EntregasMayoristas también
  // refresque su lista/pendientes sin correr un segundo timer.
  const [syncTick, setSyncTick] = useState(0);

  async function cargarEntregas() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Transferencia[]>('/api/transferencias');
      setEntregas(data);
      guardarCache(data);
    } catch (err) {
      const local = leerCache();
      setEntregas(local);
      if (local.length === 0) {
        setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las entregas');
      }
    } finally {
      setCargando(false);
    }
  }

  async function refrescarPendientes() {
    const pendientes = await listarCargasPendientes();
    setPendientesCarga(new Set(pendientes.map((p) => p.transferencia_id)));
  }

  useEffect(() => {
    cargarEntregas();
    refrescarPendientes();

    function alCambiarConexion() {
      setEnLinea(navigator.onLine);
    }
    window.addEventListener('online', alCambiarConexion);
    window.addEventListener('offline', alCambiarConexion);

    const detener = iniciarSincronizacionAutomaticaReparto(async () => {
      await refrescarPendientes();
      await cargarEntregas();
      setSyncTick((t) => t + 1);
    });

    return () => {
      window.removeEventListener('online', alCambiarConexion);
      window.removeEventListener('offline', alCambiarConexion);
      detener();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirmarCarga(id: number) {
    setConfirmandoId(id);
    try {
      await encolarCarga(id);
      await refrescarPendientes();
      // Si hay señal ahora mismo, no hace falta esperar al próximo backoff.
      sincronizarCargas().then(async () => {
        await refrescarPendientes();
        await cargarEntregas();
      });
    } finally {
      setConfirmandoId(null);
    }
  }

  const entregasHoy = useMemo(() => entregas.filter((t) => esHoy(t.creado_en)), [entregas]);

  const grupos = useMemo(() => {
    const mapa = new Map<string, Transferencia[]>();
    for (const t of entregasHoy) {
      const lista = mapa.get(t.destino_nombre) ?? [];
      lista.push(t);
      mapa.set(t.destino_nombre, lista);
    }
    return [...mapa.entries()];
  }, [entregasHoy]);

  if (!usuario) return null;

  const totalPendientesCarga = pendientesCarga.size;
  const indicador = enLinea ? (
    totalPendientesCarga > 0 ? (
      <span className="barra-superior__indicador barra-superior__indicador--pendientes">
        {totalPendientesCarga} carga(s) pendiente(s) de enviar
      </span>
    ) : null
  ) : (
    <span className="barra-superior__indicador barra-superior__indicador--offline">
      Sin conexión{totalPendientesCarga > 0 ? ` · ${totalPendientesCarga} pendiente(s)` : ''}
    </span>
  );

  return (
    <SueloClaro>
      <BarraSuperior titulo="Reparto" extra={indicador} />
      <main className="contenido">
        <div className="panel-seccion" style={{ borderLeftColor: COLOR_ROL[usuario.rol] }}>
          <h2>Entregas de hoy</h2>

          {cargando && <p>Cargando…</p>}
          {error && <p className="texto-error">{error}</p>}
          {!cargando && !error && grupos.length === 0 && (
            <p className="compra__sin-datos">No tenés entregas asignadas para hoy.</p>
          )}

          {grupos.map(([destino, lista]) => (
            <div key={destino} style={{ marginBottom: 24 }}>
              <h3>{destino}</h3>
              {lista.map((t) => {
                const cargaPendiente = t.estado === 'cargada' && pendientesCarga.has(t.id);
                return (
                  <div key={t.id} className="merma-fila" style={{ flexWrap: 'wrap' }}>
                    <div className="merma-fila__info">
                      <strong>{t.pedido_numero ?? 'Transferencia directa'}</strong>
                      <span>
                        {formatoFecha(t.creado_en)} ·{' '}
                        {t.renglones
                          .map((r) => `${formatoNumero(r.cantidad_enviada)} ${r.unidad_venta} de ${r.producto_nombre}`)
                          .join(' · ')}
                      </span>
                    </div>
                    {cargaPendiente ? (
                      <span className="badge-estado badge-estado--pendiente_envio">
                        Carga pendiente de enviar
                      </span>
                    ) : t.estado === 'cargada' ? (
                      <button
                        type="button"
                        className="btn btn-principal btn-xl"
                        onClick={() => confirmarCarga(t.id)}
                        disabled={confirmandoId === t.id}
                      >
                        {confirmandoId === t.id ? 'Confirmando…' : 'Confirmar carga'}
                      </button>
                    ) : (
                      <span className={`badge-estado badge-estado--${t.estado}`}>
                        {ETIQUETA_ESTADO[t.estado]}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <RecepcionTransferencias colorBorde={COLOR_ROL[usuario.rol]} />
        <EntregasMayoristas colorBorde={COLOR_ROL[usuario.rol]} syncTick={syncTick} />
      </main>
    </SueloClaro>
  );
}
