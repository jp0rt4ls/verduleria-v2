import { useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFechaCorta, formatoNumero } from '../../utilidades/formato';
import { productosParaBuscador } from '../../utilidades/productos';
import { Selector } from '../../componentes/Selector';
import { Modal } from '../../componentes/Modal';

type Mercado = 'norte' | 'sur' | 'central';

interface Usuario {
  id: number;
  nombre: string;
  rol: string;
  activo: boolean;
}

interface Producto {
  id: number;
  nombre: string;
  unidad_compra: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface RenglonForm {
  producto_id: number;
  producto_nombre: string;
  cantidad_pedida: string;
  unidad: string;
}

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

interface Lista {
  id: number;
  numero_orden: string;
  fecha: string;
  mercado: Mercado;
  camionero_id: number;
  camionero_nombre: string | null;
  armada_por_nombre: string | null;
  estado: 'armada' | 'en_curso' | 'cerrada';
  observaciones: string | null;
  renglones: ListaRenglon[];
  anulada: boolean;
  motivo_anulacion: string | null;
}

const ETIQUETA_MERCADO: Record<string, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

const ETIQUETA_ESTADO: Record<string, string> = {
  armada: 'Armada',
  en_curso: 'En curso',
  cerrada: 'Cerrada',
};

const SUGERIDOS_CANTIDAD = 12;

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function ListaCompra() {
  const [camioneros, setCamioneros] = useState<Usuario[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);

  const [mercado, setMercado] = useState<Mercado | ''>('');
  const [camioneroId, setCamioneroId] = useState<number | ''>('');
  const [fecha, setFecha] = useState(hoyISO());
  const [observaciones, setObservaciones] = useState('');
  const [renglones, setRenglones] = useState<RenglonForm[]>([]);

  const [busqueda, setBusqueda] = useState('');
  const [productoIdEnCurso, setProductoIdEnCurso] = useState<number | ''>('');
  const [cantidadEnCurso, setCantidadEnCurso] = useState('');

  const [guardando, setGuardando] = useState(false);
  const [cargandoRepetir, setCargandoRepetir] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [avisoForm, setAvisoForm] = useState('');

  const [listas, setListas] = useState<Lista[]>([]);
  const [cargandoListas, setCargandoListas] = useState(true);
  const [errorListas, setErrorListas] = useState('');
  const [seleccionada, setSeleccionada] = useState<Lista | null>(null);

  // F3 [#34]: anular una lista `armada` o cerrar a mano una `en_curso`,
  // siempre con motivo.
  const [dandoDeBaja, setDandoDeBaja] = useState<{ lista: Lista; accion: 'anular' | 'cerrar' } | null>(null);
  const [motivoBaja, setMotivoBaja] = useState('');
  const [guardandoBaja, setGuardandoBaja] = useState(false);
  const [errorBaja, setErrorBaja] = useState('');

  const productosFiltrados = useMemo(
    () => productosParaBuscador(productos, busqueda),
    [productos, busqueda]
  );

  async function cargarListas() {
    setCargandoListas(true);
    setErrorListas('');
    try {
      const data = await apiFetch<Lista[]>('/api/listas-compra');
      setListas(data);
    } catch (err) {
      setErrorListas(err instanceof ApiError ? err.message : 'No se pudieron cargar las listas');
    } finally {
      setCargandoListas(false);
    }
  }

  useEffect(() => {
    apiFetch<Usuario[]>('/api/usuarios')
      .then((data) => setCamioneros(data.filter((u) => u.rol === 'camionero' && u.activo)))
      .catch(() => setCamioneros([]));
    apiFetch<Producto[]>('/api/productos')
      .then((data) => setProductos(data.filter((p) => p.activo)))
      .catch(() => setProductos([]));
    cargarListas();
  }, []);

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
      setErrorForm('Ese producto ya está en la lista');
      return;
    }
    setRenglones((actual) => [
      ...actual,
      {
        producto_id: producto.id,
        producto_nombre: producto.nombre,
        cantidad_pedida: cantidadEnCurso,
        unidad: producto.unidad_compra,
      },
    ]);
    setProductoIdEnCurso('');
    setCantidadEnCurso('');
    setBusqueda('');
  }

  function quitarRenglon(productoId: number) {
    setRenglones((actual) => actual.filter((r) => r.producto_id !== productoId));
  }

  function cambiarCantidadRenglon(productoId: number, valor: string) {
    setRenglones((actual) =>
      actual.map((r) => (r.producto_id === productoId ? { ...r, cantidad_pedida: valor } : r))
    );
  }

  // R0 ya calcula, por producto, cuántos bultos se venden por semana
  // (ingreso_semanal_bultos): son los candidatos naturales para "sugerir"
  // qué comprar sin que el Admin tenga que tipear todo el catálogo.
  function agregarSugeridos() {
    const yaCargados = new Set(renglones.map((r) => r.producto_id));
    const sugeridos = productosParaBuscador(productos, '')
      .filter((p) => !yaCargados.has(p.id) && Number(p.ingreso_semanal_bultos ?? 0) > 0)
      .slice(0, SUGERIDOS_CANTIDAD);
    if (sugeridos.length === 0) {
      setErrorForm('No hay productos con consumo semanal cargado para sugerir');
      return;
    }
    setErrorForm('');
    setRenglones((actual) => [
      ...actual,
      ...sugeridos.map((p) => ({
        producto_id: p.id,
        producto_nombre: p.nombre,
        cantidad_pedida: String(Math.round(Number(p.ingreso_semanal_bultos))),
        unidad: p.unidad_compra,
      })),
    ]);
  }

  async function repetirUltima() {
    if (camioneroId === '') {
      setErrorForm('Elegí primero el camionero para poder repetir su última lista');
      return;
    }
    setErrorForm('');
    setCargandoRepetir(true);
    try {
      const params = new URLSearchParams({ camionero_id: String(camioneroId) });
      if (mercado) params.set('mercado', mercado);
      const ultima = await apiFetch<Lista>(`/api/listas-compra/ultima?${params.toString()}`);
      setMercado(ultima.mercado);
      setRenglones(
        ultima.renglones.map((r) => ({
          producto_id: r.producto_id,
          producto_nombre: r.producto_nombre,
          cantidad_pedida: r.cantidad_pedida,
          unidad: r.unidad,
        }))
      );
      setAvisoForm(`Renglones de la orden ${ultima.numero_orden} cargados, revisalos antes de guardar`);
    } catch (err) {
      setErrorForm(
        err instanceof ApiError ? err.message : 'No se pudo traer la última lista de ese camionero'
      );
    } finally {
      setCargandoRepetir(false);
    }
  }

  function limpiarForm() {
    setMercado('');
    setCamioneroId('');
    setFecha(hoyISO());
    setObservaciones('');
    setRenglones([]);
  }

  async function guardarLista() {
    setErrorForm('');
    setAvisoForm('');
    if (!mercado) {
      setErrorForm('Elegí el mercado');
      return;
    }
    if (camioneroId === '') {
      setErrorForm('Elegí el camionero');
      return;
    }
    if (renglones.length === 0) {
      setErrorForm('Agregá al menos un renglón');
      return;
    }
    const renglonesInvalidos = renglones.some((r) => !(Number(r.cantidad_pedida) > 0) || !r.unidad.trim());
    if (renglonesInvalidos) {
      setErrorForm('Todos los renglones necesitan cantidad mayor a cero y unidad');
      return;
    }

    setGuardando(true);
    try {
      await apiFetch('/api/listas-compra', {
        method: 'POST',
        body: JSON.stringify({
          mercado,
          camionero_id: camioneroId,
          fecha,
          observaciones: observaciones.trim() ? observaciones.trim() : null,
          renglones: renglones.map((r) => ({
            producto_id: r.producto_id,
            cantidad_pedida: Number(r.cantidad_pedida),
            unidad: r.unidad,
          })),
        }),
      });
      setAvisoForm('Lista de compra armada');
      limpiarForm();
      await cargarListas();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo armar la lista');
    } finally {
      setGuardando(false);
    }
  }

  function abrirBaja(lista: Lista, accion: 'anular' | 'cerrar') {
    setDandoDeBaja({ lista, accion });
    setMotivoBaja('');
    setErrorBaja('');
  }

  async function confirmarBaja() {
    if (!dandoDeBaja) return;
    if (!motivoBaja.trim()) {
      setErrorBaja('Contá el motivo');
      return;
    }
    setGuardandoBaja(true);
    setErrorBaja('');
    try {
      await apiFetch(`/api/listas-compra/${dandoDeBaja.lista.id}/${dandoDeBaja.accion}`, {
        method: 'PUT',
        body: JSON.stringify({ motivo: motivoBaja.trim() }),
      });
      setDandoDeBaja(null);
      setSeleccionada(null);
      await cargarListas();
    } catch (err) {
      setErrorBaja(
        err instanceof ApiError
          ? err.message
          : `No se pudo ${dandoDeBaja.accion === 'anular' ? 'anular' : 'cerrar'} la lista`
      );
    } finally {
      setGuardandoBaja(false);
    }
  }

  function etiquetaRenglon(r: ListaRenglon): { texto: string; clase: string } {
    if (r.comprado) {
      return {
        texto: `Comprado: ${formatoNumero(r.cantidad_comprada ?? 0)} ${r.unidad}`,
        clase: 'badge-estado--en_curso',
      };
    }
    if (seleccionada?.estado === 'cerrada') {
      return { texto: 'No conseguido', clase: 'badge-estado--anulada' };
    }
    return { texto: 'Pendiente', clase: 'badge-estado--armada' };
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Lista de compra</h1>
      </div>

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Armar lista</h2>
        <div className="form-panel" style={{ gap: 12 }}>
          <label style={{ color: 'var(--dtinta)' }}>
            Mercado
            <Selector
              value={mercado}
              onChange={(e) => setMercado(e.target.value as Mercado | '')}
            >
              <option value="">Elegí un mercado…</option>
              {Object.entries(ETIQUETA_MERCADO).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Camionero
            <Selector
              value={camioneroId}
              onChange={(e) => setCamioneroId(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">Elegí un camionero…</option>
              {camioneros.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Fecha
            <input
              className="input-oscuro"
              type="date"
              value={fecha}
              onChange={(e) => setFecha(e.target.value)}
            />
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Observaciones (opcional)
            <input
              className="input-oscuro"
              type="text"
              placeholder="Notas para el camionero…"
              value={observaciones}
              onChange={(e) => setObservaciones(e.target.value)}
            />
          </label>

          <div className="tabla__acciones">
            <button
              type="button"
              className="btn btn-secundario"
              onClick={repetirUltima}
              disabled={cargandoRepetir}
            >
              {cargandoRepetir ? 'Buscando…' : 'Repetir última'}
            </button>
            <button type="button" className="btn btn-secundario" onClick={agregarSugeridos}>
              Agregar sugeridos
            </button>
          </div>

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
                  {p.nombre} (por {p.unidad_compra})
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
                    <th>Unidad</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {renglones.map((r) => (
                    <tr key={r.producto_id}>
                      <td>{r.producto_nombre}</td>
                      <td>
                        <input
                          className="input-celda"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={r.cantidad_pedida}
                          onChange={(e) => cambiarCantidadRenglon(r.producto_id, e.target.value)}
                        />
                      </td>
                      <td>{r.unidad}</td>
                      <td className="tabla__acciones">
                        <button
                          type="button"
                          className="btn btn-anular"
                          onClick={() => quitarRenglon(r.producto_id)}
                        >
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
          <button type="button" className="btn btn-principal" onClick={guardarLista} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Armar lista'}
          </button>
        </div>
      </div>

      <div className="seccion__cabecera" style={{ marginTop: 28 }}>
        <h1>Listas armadas</h1>
      </div>
      {cargandoListas && <p>Cargando…</p>}
      {errorListas && <p className="texto-error">{errorListas}</p>}
      {!cargandoListas && !errorListas && (
        <>
          <div className="tabla-scroll">
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Orden</th>
                  <th>Fecha</th>
                  <th>Mercado</th>
                  <th>Camionero</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {listas.map((l) => (
                  <tr key={l.id}>
                    <td>{l.numero_orden}</td>
                    <td>{formatoFechaCorta(l.fecha)}</td>
                    <td>{ETIQUETA_MERCADO[l.mercado] ?? l.mercado}</td>
                    <td>{l.camionero_nombre}</td>
                    <td>
                      <span className={`badge-estado badge-estado--${l.estado}`}>
                        {ETIQUETA_ESTADO[l.estado] ?? l.estado}
                      </span>
                      {l.anulada && (
                        <span className="badge-estado badge-estado--anulada" style={{ marginLeft: 6 }}>
                          Anulada
                        </span>
                      )}
                    </td>
                    <td className="tabla__acciones">
                      <button
                        type="button"
                        className="btn btn-secundario"
                        onClick={() => setSeleccionada(l)}
                      >
                        Ver
                      </button>
                      {!l.anulada && l.estado === 'armada' && (
                        <button type="button" className="btn btn-anular" onClick={() => abrirBaja(l, 'anular')}>
                          Anular
                        </button>
                      )}
                      {!l.anulada && l.estado === 'en_curso' && (
                        <button type="button" className="btn btn-anular" onClick={() => abrirBaja(l, 'cerrar')}>
                          Cerrar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {listas.length === 0 && (
                  <tr>
                    <td colSpan={6}>Todavía no se armó ninguna lista.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {seleccionada && (
            <div className="compras-detalle" style={{ marginTop: 16 }}>
              <div className="compras-detalle__renglones">
                <h2>
                  Orden {seleccionada.numero_orden}{' '}
                  <small>
                    ({ETIQUETA_MERCADO[seleccionada.mercado] ?? seleccionada.mercado} ·{' '}
                    {seleccionada.camionero_nombre} · armada por {seleccionada.armada_por_nombre})
                  </small>
                </h2>
                {seleccionada.observaciones && <p>"{seleccionada.observaciones}"</p>}
                {seleccionada.anulada && (
                  <p className="texto-error">
                    {seleccionada.estado === 'cerrada' && seleccionada.motivo_anulacion
                      ? `Cerrada a mano por Admin: ${seleccionada.motivo_anulacion}`
                      : `Anulada: ${seleccionada.motivo_anulacion}`}
                  </p>
                )}
                <div className="tabla-scroll">
                  <table className="tabla-numeros">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Pedido</th>
                        <th>Estado</th>
                        <th>Observación</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seleccionada.renglones.map((r) => {
                        const etiqueta = etiquetaRenglon(r);
                        return (
                          <tr key={r.id}>
                            <td>{r.producto_nombre}</td>
                            <td>
                              {formatoNumero(r.cantidad_pedida)} {r.unidad}
                            </td>
                            <td>
                              <span className={`badge-estado ${etiqueta.clase}`}>{etiqueta.texto}</span>
                            </td>
                            <td>{r.observacion ?? '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="compras-detalle__acciones">
                  <button type="button" className="btn btn-secundario" onClick={() => setSeleccionada(null)}>
                    Cerrar
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {dandoDeBaja && (
        <Modal
          titulo={`${dandoDeBaja.accion === 'anular' ? 'Anular' : 'Cerrar'} orden ${dandoDeBaja.lista.numero_orden}`}
          onCerrar={() => setDandoDeBaja(null)}
        >
          <div className="form-panel">
            <p>
              {dandoDeBaja.accion === 'anular'
                ? 'El camionero deja de verla en su checklist. No se borra: queda anulada con tu nombre y la fecha.'
                : 'El camionero deja de verla en su checklist, sin que se convierta en una compra. No se borra: queda cerrada con tu nombre y la fecha.'}
            </p>
            <label>
              Motivo
              <input value={motivoBaja} onChange={(e) => setMotivoBaja(e.target.value)} autoFocus />
            </label>
            {errorBaja && <p className="texto-error">{errorBaja}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setDandoDeBaja(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-anular" onClick={confirmarBaja} disabled={guardandoBaja}>
                {guardandoBaja ? 'Guardando…' : dandoDeBaja.accion === 'anular' ? 'Confirmar anulación' : 'Confirmar cierre'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
