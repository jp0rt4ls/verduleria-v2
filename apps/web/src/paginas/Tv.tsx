import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CLAVE_TOKEN, useAuth } from '../auth/AuthContext';
import { SueloOscuro } from '../layouts/SueloOscuro';
import { formatearPesos, formatoNumero } from '../utilidades/formato';

// C2 · Tablero TV de la sala administrativa (docs/03-mapping.md, Fase 5).
// Pantalla completa, suelo oscuro, sin botones, se actualiza sola cada 30
// segundos (polling — nada de websockets, como pide el paquete). Vive fuera
// de <RutaProtegida> a propósito: tiene que abrir en un televisor sin sesión
// con `/tv?token=…` (el token de solo lectura de `configuracion.tv_token`,
// generado en Tablero → Configuración). Si un Dueño/Admin logueado entra por
// el menú del Tablero, este mismo componente manda su JWT (como cualquier
// otra pantalla) y la API lo acepta igual — ver
// `requiereRolOTokenTv` en `apps/api/src/middleware/auth.ts`.
interface TvResumen {
  generado_en: string;
  ventas: {
    total_hoy: number;
    total_semana_pasada: number;
    variacion_pct: number | null;
    por_sucursal: { sucursal_id: number; sucursal_nombre: string; total_hoy: number; ultima_venta_hora: string | null }[];
  };
  pedidos: {
    sucursal: Record<string, number>;
    mayoristas: { numero: string; cliente_nombre: string; estado: string }[];
  };
  compras: {
    total_hoy: number;
    validadas_hoy: number;
    costo_total: number;
    detalle: {
      id: number;
      mercado: string;
      proveedor_nombre: string;
      estado: string;
      total: number | null;
      validada: boolean;
      descargada: boolean;
      numero_orden: string | null;
    }[];
  };
  merma: {
    hoy: number;
    semana: number;
    top5: { producto_nombre: string; importe: number }[];
    por_sucursal: { sucursal_nombre: string; importe: number }[];
  };
  cajas: {
    umbral_diferencia: number;
    sucursales: {
      sucursal_id: number;
      sucursal_nombre: string;
      estado: 'sin_cerrar' | 'cerrado' | 'revisado' | 'observado';
      diferencia: number | null;
      diferencia_supera_umbral: boolean;
    }[];
  };
  negocio: {
    semanas: { desde: string; hasta: string; total: number }[];
    ticket_promedio: number;
    clientes_nuevos_semana: number;
    margen_bruto: number;
  };
}

const ETIQUETA_MERCADO: Record<string, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

const ETIQUETA_ESTADO_COMPRA: Record<string, string> = {
  borrador: 'Borrador',
  enviada: 'Enviada',
  validada: 'Validada',
  anulada: 'Anulada',
};

const ETIQUETA_ESTADO_RENDICION: Record<string, string> = {
  sin_cerrar: 'Sin cerrar',
  cerrado: 'Cerrado',
  revisado: 'Revisado',
  observado: 'Observado',
};

const ETIQUETA_ESTADO_PEDIDO_SUCURSAL: Record<string, string> = {
  pendiente: 'Pendientes',
  confirmado: 'Confirmados',
  en_reparto: 'En reparto',
  entregado: 'Entregados',
};

const ETIQUETA_ESTADO_MAYORISTA: Record<string, { texto: string; fondo: string; letra: string }> = {
  pedido: { texto: 'Pedido', fondo: 'var(--aviso-bg)', letra: 'var(--aviso)' },
  en_ruta: { texto: 'En ruta', fondo: 'var(--aviso-bg)', letra: 'var(--aviso)' },
  entregado: { texto: 'Entregado', fondo: 'var(--ok-bg)', letra: 'var(--ok)' },
  facturado: { texto: 'Facturado', fondo: 'var(--ok-bg)', letra: 'var(--ok)' },
};

const PANELES = ['ventas', 'pedidos', 'compras', 'merma', 'cajas', 'negocio'] as const;

function formatoHora(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}

function formatoFechaCortaTv(fecha: string): string {
  const [, mes, dia] = fecha.slice(0, 10).split('-');
  return `${Number(dia)}/${Number(mes)}`;
}

// No reusa `apiFetch` (apps/web/src/api/cliente.ts): esa función no expone el
// código de estado HTTP, y acá hace falta distinguir 401 (sin token/sesión —
// pantalla de "No autorizado", no reintenta) de una caída transitoria de red
// (sigue polleando, capaz se recupera solo).
async function pedirResumen(tvToken: string | null): Promise<
  { ok: true; data: TvResumen } | { ok: false; status: number; mensaje: string }
> {
  const jwt = localStorage.getItem(CLAVE_TOKEN);
  const ruta = tvToken ? `/api/tv/resumen?token=${encodeURIComponent(tvToken)}` : '/api/tv/resumen';
  try {
    const res = await fetch(ruta, {
      headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
    });
    if (!res.ok) {
      let mensaje = 'No se pudo cargar el Tablero TV';
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) mensaje = data.error;
      } catch {
        // sin cuerpo JSON en la respuesta de error
      }
      return { ok: false, status: res.status, mensaje };
    }
    return { ok: true, data: (await res.json()) as TvResumen };
  } catch {
    return { ok: false, status: 0, mensaje: 'Sin conexión con el servidor' };
  }
}

export default function Tv() {
  const [params] = useSearchParams();
  const tvToken = params.get('token');
  const { usuario } = useAuth();

  const [resumen, setResumen] = useState<TvResumen | null>(null);
  const [noAutorizado, setNoAutorizado] = useState(false);
  const [error, setError] = useState('');
  const [panelActivo, setPanelActivo] = useState(0);
  // F4 [#47]: última vez que `GET /api/tv/resumen` contestó bien — de acá
  // salen el "Actualizado hace N s" de arriba a la derecha y la franja
  // amarilla si pasan 3 minutos sin una respuesta buena.
  const [ultimoOk, setUltimoOk] = useState<Date | null>(null);
  const [ahora, setAhora] = useState(() => new Date());

  useEffect(() => {
    let cancelado = false;

    async function cargar() {
      const r = await pedirResumen(tvToken);
      if (cancelado) return;
      if (!r.ok) {
        if (r.status === 401) {
          setNoAutorizado(true);
        } else {
          setError(r.mensaje);
        }
        return;
      }
      setError('');
      setNoAutorizado(false);
      setResumen(r.data);
      setUltimoOk(new Date());
    }

    cargar();
    const intervalo = setInterval(cargar, 30000);
    return () => {
      cancelado = true;
      clearInterval(intervalo);
    };
  }, [tvToken]);

  useEffect(() => {
    const rotacion = setInterval(() => setPanelActivo((i) => (i + 1) % PANELES.length), 20000);
    return () => clearInterval(rotacion);
  }, []);

  // Reloj propio de 1 segundo: no depende del polling de 30s, así que "hace
  // N s" y la franja amarilla quedan al segundo — y desaparecen solas apenas
  // vuelve a contestar, sin esperar al próximo intento.
  useEffect(() => {
    const tick = setInterval(() => setAhora(new Date()), 1000);
    return () => clearInterval(tick);
  }, []);

  const variacion = resumen?.ventas.variacion_pct ?? null;

  const SIN_CONEXION_MS = 3 * 60 * 1000;
  const segundosDesdeOk = ultimoOk ? Math.max(0, Math.round((ahora.getTime() - ultimoOk.getTime()) / 1000)) : null;
  const sinConexion = ultimoOk != null && ahora.getTime() - ultimoOk.getTime() > SIN_CONEXION_MS;

  if (noAutorizado) {
    return (
      <SueloOscuro>
        <div className="tv-shell">
          <div className="tv-error">
            No autorizado. Pedile a Dueño/Admin el enlace de /tv desde Tablero → Configuración.
          </div>
        </div>
      </SueloOscuro>
    );
  }

  return (
    <SueloOscuro>
      <div className="tv-shell">
        <header className="tv-header">
          <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="tv-header__logo" />
          <h1 className="tv-header__titulo">Tablero TV</h1>
          {(usuario?.rol === 'dueno' || usuario?.rol === 'admin') && (
            <Link to="/tablero" className="tv-volver">
              ← Volver al tablero
            </Link>
          )}
          <div className="tv-header__reloj">
            <span className="tv-header__hora">{resumen ? formatoHora(resumen.generado_en) : '—:—'}</span>
            <span className="tv-header__actualizado">
              {segundosDesdeOk != null ? `Actualizado hace ${segundosDesdeOk} s` : 'cargando…'}
            </span>
          </div>
        </header>

        {/* F4 [#47]: franja de aviso, sin botones — el paquete original de C2
            pide "sin botones" para toda esta pantalla, y este aviso no es la
            excepción. Aparece a los 3 minutos sin una respuesta buena del
            servidor y desaparece sola apenas vuelve a contestar. */}
        {sinConexion && (
          <div className="tv-banner-aviso">
            Sin conexión con el sistema desde {formatoHora(ultimoOk!.toISOString())}
          </div>
        )}

        {error && <p className="tv-estado">{error} — reintentando…</p>}

        {!resumen && !error && <p className="tv-estado">Cargando…</p>}

        {resumen && (
          <div className="tv-grid">
            {/* Panel 1 · Ventas de hoy en tiempo real ------------------- */}
            <section className={`tv-panel${PANELES[panelActivo] === 'ventas' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Ventas de hoy</h2>
              <div className="tv-panel__cuerpo">
                <div className="tv-stat-row">
                  <div className="tv-stat">
                    <span className="tv-stat__valor">{formatearPesos(resumen.ventas.total_hoy)}</span>
                    <span className="tv-stat__etiqueta">Total consolidado</span>
                  </div>
                  <div className="tv-stat">
                    <span
                      className={`tv-stat__valor ${
                        variacion == null ? '' : variacion >= 0 ? 'tv-stat__valor--ok' : 'tv-stat__valor--critico'
                      }`}
                    >
                      {variacion == null ? '—' : `${variacion >= 0 ? '↑' : '↓'} ${formatoNumero(Math.abs(variacion))}%`}
                    </span>
                    <span className="tv-stat__etiqueta">
                      vs. mismo día semana pasada ({formatearPesos(resumen.ventas.total_semana_pasada)})
                    </span>
                  </div>
                </div>
                <div className="tv-lista">
                  {resumen.ventas.por_sucursal.map((s) => (
                    <div key={s.sucursal_id} className="tv-lista__fila">
                      <span>
                        {s.sucursal_nombre}{' '}
                        <span className="tv-lista__secundario">última venta {formatoHora(s.ultima_venta_hora)}</span>
                      </span>
                      <span className="tv-lista__valor">{formatearPesos(s.total_hoy)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Panel 2 · Pedidos y reparto -------------------------------- */}
            <section className={`tv-panel${PANELES[panelActivo] === 'pedidos' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Pedidos y reparto</h2>
              <div className="tv-panel__cuerpo">
                <div className="tv-stat-row">
                  {Object.entries(ETIQUETA_ESTADO_PEDIDO_SUCURSAL).map(([clave, etiqueta]) => (
                    <div key={clave} className="tv-stat">
                      <span className="tv-stat__valor">{resumen.pedidos.sucursal[clave] ?? 0}</span>
                      <span className="tv-stat__etiqueta">{etiqueta}</span>
                    </div>
                  ))}
                </div>
                <div className="tv-lista">
                  <span className="tv-lista__secundario">Pedidos mayoristas de hoy</span>
                  {resumen.pedidos.mayoristas.map((p) => {
                    const e = ETIQUETA_ESTADO_MAYORISTA[p.estado] ?? { texto: p.estado, fondo: 'var(--dlinea)', letra: 'var(--dtinta)' };
                    return (
                      <div key={p.numero} className="tv-lista__fila">
                        <span>
                          {p.numero} — {p.cliente_nombre}
                        </span>
                        <span className="badge-estado" style={{ background: e.fondo, color: e.letra }}>
                          {e.texto}
                        </span>
                      </div>
                    );
                  })}
                  {resumen.pedidos.mayoristas.length === 0 && <span className="tv-sin-datos">Sin pedidos mayoristas hoy.</span>}
                </div>
              </div>
            </section>

            {/* Panel 3 · Compras de hoy ----------------------------------- */}
            <section className={`tv-panel${PANELES[panelActivo] === 'compras' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Compras de hoy</h2>
              <div className="tv-panel__cuerpo">
                <div className="tv-stat-row">
                  <div className="tv-stat">
                    <span className="tv-stat__valor">
                      {resumen.compras.validadas_hoy}/{resumen.compras.total_hoy}
                    </span>
                    <span className="tv-stat__etiqueta">Validadas / órdenes de hoy</span>
                  </div>
                  <div className="tv-stat">
                    <span className="tv-stat__valor">{formatearPesos(resumen.compras.costo_total)}</span>
                    <span className="tv-stat__etiqueta">Costo total validado</span>
                  </div>
                </div>
                <div className="tv-lista">
                  {resumen.compras.detalle.map((c) => (
                    <div key={c.id} className="tv-lista__fila">
                      <span>
                        {c.numero_orden ? `${c.numero_orden} — ` : ''}
                        {c.proveedor_nombre}{' '}
                        <span className="tv-lista__secundario">{ETIQUETA_MERCADO[c.mercado] ?? c.mercado}</span>
                      </span>
                      <span className={`badge-estado badge-estado--${c.estado}`}>{ETIQUETA_ESTADO_COMPRA[c.estado] ?? c.estado}</span>
                    </div>
                  ))}
                  {resumen.compras.detalle.length === 0 && <span className="tv-sin-datos">Sin órdenes de compra hoy.</span>}
                </div>
              </div>
            </section>

            {/* Panel 4 · Merma -------------------------------------------- */}
            <section className={`tv-panel tv-panel--critico${PANELES[panelActivo] === 'merma' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Merma</h2>
              <div className="tv-panel__cuerpo">
                <div className="tv-stat-row">
                  <div className="tv-stat">
                    <span className="tv-stat__valor tv-stat__valor--critico">{formatearPesos(resumen.merma.hoy)}</span>
                    <span className="tv-stat__etiqueta">Hoy</span>
                  </div>
                  <div className="tv-stat">
                    <span className="tv-stat__valor tv-stat__valor--critico">{formatearPesos(resumen.merma.semana)}</span>
                    <span className="tv-stat__etiqueta">Acumulado 7 días</span>
                  </div>
                </div>
                <div className="tv-lista">
                  <span className="tv-lista__secundario">Top 5 de la semana</span>
                  {resumen.merma.top5.map((p) => (
                    <div key={p.producto_nombre} className="tv-lista__fila">
                      <span>{p.producto_nombre}</span>
                      <span className="tv-lista__valor">{formatearPesos(p.importe)}</span>
                    </div>
                  ))}
                  {resumen.merma.top5.length === 0 && <span className="tv-sin-datos">Sin merma confirmada en 7 días.</span>}
                </div>
              </div>
            </section>

            {/* Panel 5 · Cajas ---------------------------------------------- */}
            <section className={`tv-panel${PANELES[panelActivo] === 'cajas' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Cajas</h2>
              <div className="tv-panel__cuerpo">
                <div className="tv-lista">
                  {resumen.cajas.sucursales.map((s) => (
                    <div key={s.sucursal_id} className="tv-lista__fila">
                      <span>
                        {s.sucursal_nombre}
                        {s.diferencia != null && (
                          <span
                            className="tv-lista__secundario"
                            style={s.diferencia_supera_umbral ? { color: 'var(--critico)', fontWeight: 800 } : undefined}
                          >
                            {' '}
                            diferencia {formatearPesos(s.diferencia)}
                          </span>
                        )}
                      </span>
                      <span className={`badge-estado badge-estado--${s.estado}`}>{ETIQUETA_ESTADO_RENDICION[s.estado]}</span>
                    </div>
                  ))}
                </div>
                <span className="tv-lista__secundario">Umbral de diferencia: {formatearPesos(resumen.cajas.umbral_diferencia)}</span>
              </div>
            </section>

            {/* Panel 6 · Cómo va el negocio --------------------------------- */}
            <section className={`tv-panel${PANELES[panelActivo] === 'negocio' ? ' tv-panel--activo' : ''}`}>
              <h2 className="tv-panel__titulo">Cómo va el negocio</h2>
              <div className="tv-panel__cuerpo">
                <BarrasSemanas semanas={resumen.negocio.semanas} />
                <div className="tv-stat-row">
                  <div className="tv-stat">
                    <span className="tv-stat__valor">{formatearPesos(resumen.negocio.ticket_promedio)}</span>
                    <span className="tv-stat__etiqueta">Ticket promedio (4 semanas)</span>
                  </div>
                  <div className="tv-stat">
                    <span className="tv-stat__valor">{resumen.negocio.clientes_nuevos_semana}</span>
                    <span className="tv-stat__etiqueta">Clientes nuevos esta semana</span>
                  </div>
                  <div className="tv-stat">
                    <span
                      className={`tv-stat__valor ${resumen.negocio.margen_bruto >= 0 ? 'tv-stat__valor--ok' : 'tv-stat__valor--critico'}`}
                    >
                      {formatearPesos(resumen.negocio.margen_bruto)}
                    </span>
                    {/* F4 [#45]: "Margen bruto (sin merma)", para no confundirlo con el
                        "Margen real (con merma)" de Tablero → General (S11) — acá no se
                        resta la merma de las últimas 4 semanas, allá sí. */}
                    <span className="tv-stat__etiqueta">Margen bruto (sin merma) · 4 semanas</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </SueloOscuro>
  );
}

function BarrasSemanas({ semanas }: { semanas: { desde: string; hasta: string; total: number }[] }) {
  const max = useMemo(() => Math.max(1, ...semanas.map((s) => s.total)), [semanas]);
  return (
    <div className="tv-barras">
      {semanas.map((s) => (
        <div key={s.desde} className="tv-barras__col">
          <span className="tv-barras__valor">{formatearPesos(s.total)}</span>
          <div className="tv-barras__barra" style={{ height: `${Math.max(2, (s.total / max) * 100)}%` }} />
          <span className="tv-barras__etiqueta">
            {formatoFechaCortaTv(s.desde)}–{formatoFechaCortaTv(s.hasta)}
          </span>
        </div>
      ))}
    </div>
  );
}
