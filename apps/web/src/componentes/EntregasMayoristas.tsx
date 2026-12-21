import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import {
  encolarEntregaMayorista,
  listarEntregasMayoristasPendientes,
  sincronizarEntregasMayoristas,
} from '../offline/reparto';
import { comprimirFoto, dataUrlDeFoto } from '../utilidades/imagen';
import { formatoNumero } from '../utilidades/formato';
import { FirmaCanvas } from './FirmaCanvas';

// Entregas mayoristas del Repartidor (S8). F4 [#15]: "Entregar" ya no exige
// señal en el momento — se encola en la MISMA cola offline (IndexedDB,
// `offline/reparto.ts`) que ya usan las transferencias de S5, no una cola
// paralela. `syncTick` lo sube Reparto.tsx cada vez que el ciclo de sync
// automático (compartido con las cargas de transferencia) termina una vuelta,
// para que este panel también refresque sin duplicar el timer/backoff.
interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_pedida: string;
}

interface Pedido {
  id: number;
  numero: string;
  cliente_nombre: string;
  estado: 'pedido' | 'en_ruta' | 'entregado' | 'facturado';
  anulado: boolean;
  renglones: Renglon[];
}

type FotoBase64 = { nombre: string; mime: string; datos_base64: string };

export function EntregasMayoristas({ colorBorde, syncTick = 0 }: { colorBorde: string; syncTick?: number }) {
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [saliendoId, setSaliendoId] = useState<number | null>(null);
  const [pendientesEntrega, setPendientesEntrega] = useState<Set<number>>(new Set());

  const [entregando, setEntregando] = useState<Pedido | null>(null);
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [recibidoPor, setRecibidoPor] = useState('');
  const [modoFirma, setModoFirma] = useState<'firma' | 'foto'>('firma');
  const [firmaBase64, setFirmaBase64] = useState<string | null>(null);
  const [foto, setFoto] = useState<FotoBase64 | null>(null);
  const [procesandoFoto, setProcesandoFoto] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [errorEntrega, setErrorEntrega] = useState('');

  async function cargar() {
    setCargando(true);
    try {
      const data = await apiFetch<Pedido[]>('/api/pedidos-mayoristas');
      setPedidos(data.filter((p) => !p.anulado && (p.estado === 'pedido' || p.estado === 'en_ruta')));
      setError('');
    } catch (err) {
      // Sin señal: no se pisa la lista ya cargada — mismo criterio que
      // cargarEntregas() de Reparto.tsx con las transferencias (S5). El
      // ciclo de sync automático llama a este `cargar()` en cada vuelta
      // (offline u online) para refrescar tras encolar una entrega; sin esta
      // resiliencia, un intento mientras todavía no volvió la señal borraba
      // la lista completa (y con ella el badge "pendiente de enviar" recién
      // encolado) detrás de un mensaje de error.
      setPedidos((actual) => {
        if (actual.length === 0) {
          setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los pedidos mayoristas');
        }
        return actual;
      });
    } finally {
      setCargando(false);
    }
  }

  async function refrescarPendientesEntrega() {
    const pendientes = await listarEntregasMayoristasPendientes();
    setPendientesEntrega(new Set(pendientes.map((p) => p.pedido_id)));
  }

  useEffect(() => {
    cargar();
    refrescarPendientesEntrega();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncTick]);

  async function salir(pedido: Pedido) {
    setSaliendoId(pedido.id);
    try {
      await apiFetch(`/api/pedidos-mayoristas/${pedido.id}/salir`, { method: 'PUT' });
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo marcar la salida');
    } finally {
      setSaliendoId(null);
    }
  }

  function abrirEntrega(pedido: Pedido) {
    setEntregando(pedido);
    setErrorEntrega('');
    const iniciales: Record<number, string> = {};
    for (const r of pedido.renglones) iniciales[r.id] = r.cantidad_pedida;
    setCantidades(iniciales);
    setRecibidoPor('');
    setModoFirma('firma');
    setFirmaBase64(null);
    setFoto(null);
  }

  function cerrarEntrega() {
    setEntregando(null);
  }

  async function elegirFoto(e: React.ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setErrorEntrega('');
    setProcesandoFoto(true);
    try {
      setFoto(await comprimirFoto(archivo));
    } catch {
      setErrorEntrega('No se pudo procesar la foto');
    } finally {
      setProcesandoFoto(false);
    }
  }

  async function confirmarEntrega() {
    if (!entregando) return;
    setErrorEntrega('');
    if (!recibidoPor.trim()) {
      setErrorEntrega('Falta el nombre de quién recibe');
      return;
    }
    if (modoFirma === 'firma' && !firmaBase64) {
      setErrorEntrega('Falta la firma');
      return;
    }
    if (modoFirma === 'foto' && !foto) {
      setErrorEntrega('Falta la foto del remito');
      return;
    }
    const renglones = entregando.renglones.map((r) => ({
      id: r.id,
      cantidad_entregada: Number(cantidades[r.id] ?? 0),
    }));
    if (renglones.some((r) => !Number.isFinite(r.cantidad_entregada) || r.cantidad_entregada < 0)) {
      setErrorEntrega('Las cantidades entregadas no pueden ser negativas');
      return;
    }

    // F4 [#15]: no se manda directo — se encola en la misma IndexedDB que las
    // cargas de transferencia (offline/reparto.ts) y se intenta mandar ya
    // mismo si hay señal. Si no hay, queda "pendiente de enviar" y el ciclo
    // de sync automático (arrancado en Reparto.tsx) la manda sola al volver.
    setGuardando(true);
    try {
      await encolarEntregaMayorista({
        pedido_id: entregando.id,
        numero: entregando.numero,
        cliente_nombre: entregando.cliente_nombre,
        renglones,
        recibido_por_nombre: recibidoPor.trim(),
        firma:
          modoFirma === 'firma' && firmaBase64
            ? { nombre: 'firma.png', mime: 'image/png', datos_base64: firmaBase64 }
            : null,
        foto: modoFirma === 'foto' ? foto : null,
        creado_en: new Date().toISOString(),
      });
      cerrarEntrega();
      await refrescarPendientesEntrega();
      // Si hay señal ahora mismo, no hace falta esperar al próximo backoff.
      sincronizarEntregasMayoristas().then(async () => {
        await refrescarPendientesEntrega();
        await cargar();
      });
    } catch (err) {
      setErrorEntrega(err instanceof Error ? err.message : 'No se pudo guardar la entrega en este celular');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="panel-seccion" style={{ borderLeftColor: colorBorde }}>
      <h2>
        Pedidos mayoristas{' '}
        {pendientesEntrega.size > 0 && (
          <span className="barra-superior__indicador barra-superior__indicador--pendientes">
            {pendientesEntrega.size} entrega(s) pendiente(s) de enviar
          </span>
        )}
      </h2>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}
      {!cargando && !error && pedidos.length === 0 && (
        <p className="compra__sin-datos">No tenés pedidos mayoristas asignados.</p>
      )}

      {!cargando &&
        !error &&
        pedidos.map((p) => (
          <div key={p.id} className="merma-fila" style={{ flexWrap: 'wrap' }}>
            <div className="merma-fila__info">
              <strong>
                {p.cliente_nombre} <small>({p.numero})</small>
              </strong>
              <span>
                {p.renglones
                  .map((r) => `${formatoNumero(r.cantidad_pedida)} ${r.unidad_venta} de ${r.producto_nombre}`)
                  .join(' · ')}
              </span>
            </div>
            {p.estado === 'pedido' && (
              <button
                type="button"
                className="btn btn-secundario btn-xl"
                onClick={() => salir(p)}
                disabled={saliendoId === p.id}
              >
                {saliendoId === p.id ? 'Marcando…' : 'Salir a entregar'}
              </button>
            )}
            {p.estado === 'en_ruta' && pendientesEntrega.has(p.id) && (
              <span className="badge-estado badge-estado--pendiente_envio">
                Entrega pendiente de enviar
              </span>
            )}
            {p.estado === 'en_ruta' && !pendientesEntrega.has(p.id) && (
              <button type="button" className="btn btn-principal btn-xl" onClick={() => abrirEntrega(p)}>
                Entregar
              </button>
            )}
          </div>
        ))}

      {entregando && (
        // Nota: acá NO se reusa .compras-detalle (fondo oscuro, pensado para
        // las pantallas de Tablero → dueno/admin, suelo oscuro) — esta
        // pantalla es de Repartidor, suelo claro; con esa clase el texto
        // quedaba oscuro sobre fondo oscuro y no se leía.
        <div style={{ marginTop: 16, borderTop: '1px solid var(--linea)', paddingTop: 16 }}>
          <div>
            <h3>
              Entregar a {entregando.cliente_nombre} <small>({entregando.numero})</small>
            </h3>
            {entregando.renglones.map((r) => (
              <div key={r.id} className="descarga__renglon">
                <div className="descarga__renglon-info">
                  <strong>{r.producto_nombre}</strong>
                  <span>
                    Pedido: {formatoNumero(r.cantidad_pedida)} {r.unidad_venta}
                  </span>
                </div>
                <input
                  className="descarga__input"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={cantidades[r.id] ?? ''}
                  onChange={(e) => setCantidades((actual) => ({ ...actual, [r.id]: e.target.value }))}
                />
              </div>
            ))}

            <label style={{ display: 'block', marginTop: 12 }}>
              ¿Quién recibe?
              <input
                type="text"
                value={recibidoPor}
                onChange={(e) => setRecibidoPor(e.target.value)}
                placeholder="Nombre de quien firma o recibe…"
              />
            </label>

            <div className="tabla__acciones" style={{ marginTop: 12 }}>
              <button
                type="button"
                className={`btn ${modoFirma === 'firma' ? 'btn-principal' : 'btn-secundario'}`}
                onClick={() => setModoFirma('firma')}
              >
                Firmar en pantalla
              </button>
              <button
                type="button"
                className={`btn ${modoFirma === 'foto' ? 'btn-principal' : 'btn-secundario'}`}
                onClick={() => setModoFirma('foto')}
              >
                Foto del remito
              </button>
            </div>

            {modoFirma === 'firma' && (
              <div style={{ marginTop: 12 }}>
                <FirmaCanvas onCambiar={setFirmaBase64} />
              </div>
            )}

            {modoFirma === 'foto' && (
              <div className="compra__foto" style={{ marginTop: 12 }}>
                {!foto && (
                  <label className="compra__foto-input">
                    {procesandoFoto ? 'Procesando foto…' : '📷 Sacar/elegir foto del remito'}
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
                    <img src={dataUrlDeFoto(foto)} alt="Remito" />
                    <button type="button" className="btn btn-secundario" onClick={() => setFoto(null)}>
                      Sacar otra
                    </button>
                  </div>
                )}
              </div>
            )}

            {errorEntrega && <p className="texto-error">{errorEntrega}</p>}

            <div className="compras-detalle__acciones">
              <button type="button" className="btn btn-secundario" onClick={cerrarEntrega}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-principal btn-xl"
                onClick={confirmarEntrega}
                disabled={guardando}
              >
                {guardando ? 'Confirmando…' : 'Confirmar entrega'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
