import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { CantidadStock } from '../../componentes/CantidadStock';
import { Modal } from '../../componentes/Modal';
import { formatoFecha, formatoNumero, formatearPesos } from '../../utilidades/formato';

interface Producto {
  id: number;
  nombre: string;
  unidad_compra: string;
  unidad_venta: string;
  factor_conversion: string;
  precio_costo: string;
  precio_minorista: string;
  precio_mayorista: string;
  precio_traspaso: string;
  precio_medio_bulto: string | null;
  precio_bulto: string | null;
  precio_deposito: string | null;
  oferta: string | null;
  activo: boolean;
}

interface HistorialFila {
  id: number;
  campo: string;
  valor_anterior: string;
  valor_nuevo: string;
  usuario_nombre: string;
  fecha_hora: string;
}

interface Sucursal {
  id: number;
  es_central: boolean;
}

interface FilaStock {
  producto_id: number;
  cantidad: string;
}

const ETIQUETA_CAMPO: Record<string, string> = {
  precio_costo: 'Costo',
  precio_minorista: 'Minorista',
  precio_mayorista: 'Mayorista',
  precio_traspaso: 'Traspaso',
  precio_medio_bulto: '½ Bulto',
  precio_bulto: 'Bulto',
  precio_deposito: 'Depósito',
};

interface FormProducto {
  nombre: string;
  unidad_compra: string;
  unidad_venta: string;
  factor_conversion: string;
  precio_costo: string;
  precio_minorista: string;
  precio_mayorista: string;
  precio_traspaso: string;
  precio_medio_bulto: string;
  precio_bulto: string;
  precio_deposito: string;
  oferta: string;
  activo: boolean;
}

const FORM_VACIO: FormProducto = {
  nombre: '',
  unidad_compra: '',
  unidad_venta: '',
  factor_conversion: '',
  precio_costo: '',
  precio_minorista: '',
  precio_mayorista: '',
  precio_traspaso: '',
  precio_medio_bulto: '',
  precio_bulto: '',
  precio_deposito: '',
  oferta: '',
  activo: true,
};

const POR_PAGINA = 30;

export default function Productos() {
  const [productos, setProductos] = useState<Producto[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [busqueda, setBusqueda] = useState('');
  const [soloActivos, setSoloActivos] = useState(true);
  const [pagina, setPagina] = useState(1);

  const [editando, setEditando] = useState<Producto | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [form, setForm] = useState<FormProducto>(FORM_VACIO);
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  const [historialDe, setHistorialDe] = useState<Producto | null>(null);
  const [historial, setHistorial] = useState<HistorialFila[]>([]);
  const [cargandoHistorial, setCargandoHistorial] = useState(false);

  // F2 · Punto 1: edición en línea — el lápiz al lado del tilde de "Activo"
  // pone la fila en modo edición (precios y oferta directo en la celda, como
  // Excel: Enter guarda, Esc cancela, Tab pasa a la siguiente celda con el
  // comportamiento nativo del navegador). El modal Editar sigue existiendo
  // para el resto de los campos (nombre, unidades, factor, activo).
  const [filaEditando, setFilaEditando] = useState<number | null>(null);
  const [valoresFila, setValoresFila] = useState<Record<string, string>>({});
  const [guardandoFila, setGuardandoFila] = useState(false);
  const [errorFila, setErrorFila] = useState('');

  // F7 · Punto 4: el stock negativo nunca se oculta — acá se muestra el de
  // Casa Central (el depósito) al lado de cada producto, para que Dueño/
  // Admin lo vean sin salir del maestro. `stockPorProducto` queda vacío (sin
  // romper la tabla) si el pedido falla o si todavía no hay una sucursal
  // marcada `es_central`.
  const [stockPorProducto, setStockPorProducto] = useState<Map<number, string>>(new Map());

  async function cargarStockCentral() {
    try {
      const sucursales = await apiFetch<Sucursal[]>('/api/sucursales');
      const central = sucursales.find((s) => s.es_central);
      if (!central) return;
      const stock = await apiFetch<FilaStock[]>(`/api/stock?sucursal_id=${central.id}`);
      setStockPorProducto(new Map(stock.map((f) => [f.producto_id, f.cantidad])));
    } catch {
      setStockPorProducto(new Map());
    }
  }

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Producto[]>('/api/productos');
      setProductos(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los productos');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
    cargarStockCentral();
  }, []);

  useEffect(() => {
    setPagina(1);
  }, [busqueda, soloActivos]);

  const filtrados = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    return productos.filter((p) => {
      if (soloActivos && !p.activo) return false;
      if (texto && !p.nombre.toLowerCase().includes(texto)) return false;
      return true;
    });
  }, [productos, busqueda, soloActivos]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const paginaActual = Math.min(pagina, totalPaginas);
  const visibles = filtrados.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA);

  function abrirNuevo() {
    setEditando(null);
    setForm(FORM_VACIO);
    setErrorForm('');
    setMostrarForm(true);
  }

  function abrirEditar(p: Producto) {
    setEditando(p);
    setForm({
      nombre: p.nombre,
      unidad_compra: p.unidad_compra,
      unidad_venta: p.unidad_venta,
      factor_conversion: p.factor_conversion,
      precio_costo: p.precio_costo,
      precio_minorista: p.precio_minorista,
      precio_mayorista: p.precio_mayorista,
      precio_traspaso: p.precio_traspaso,
      precio_medio_bulto: p.precio_medio_bulto ?? '',
      precio_bulto: p.precio_bulto ?? '',
      precio_deposito: p.precio_deposito ?? '',
      oferta: p.oferta ?? '',
      activo: p.activo,
    });
    setErrorForm('');
    setMostrarForm(true);
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setErrorForm('');

    const cuerpo = {
      nombre: form.nombre.trim(),
      unidad_compra: form.unidad_compra.trim(),
      unidad_venta: form.unidad_venta.trim(),
      factor_conversion: Number(form.factor_conversion),
      precio_costo: Number(form.precio_costo),
      precio_minorista: Number(form.precio_minorista),
      precio_mayorista: Number(form.precio_mayorista),
      precio_traspaso: Number(form.precio_traspaso),
      precio_medio_bulto: form.precio_medio_bulto.trim() === '' ? null : Number(form.precio_medio_bulto),
      precio_bulto: form.precio_bulto.trim() === '' ? null : Number(form.precio_bulto),
      precio_deposito: form.precio_deposito.trim() === '' ? null : Number(form.precio_deposito),
      oferta: form.oferta.trim() === '' ? null : form.oferta.trim(),
      activo: form.activo,
    };

    setGuardando(true);
    try {
      if (editando) {
        await apiFetch(`/api/productos/${editando.id}`, {
          method: 'PUT',
          body: JSON.stringify(cuerpo),
        });
      } else {
        await apiFetch('/api/productos', { method: 'POST', body: JSON.stringify(cuerpo) });
      }
      setMostrarForm(false);
      await cargar();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo guardar el producto');
    } finally {
      setGuardando(false);
    }
  }

  function iniciarEdicionFila(p: Producto) {
    setFilaEditando(p.id);
    setValoresFila({
      precio_costo: p.precio_costo,
      precio_minorista: p.precio_minorista,
      precio_mayorista: p.precio_mayorista,
      precio_traspaso: p.precio_traspaso,
      precio_medio_bulto: p.precio_medio_bulto ?? '',
      precio_bulto: p.precio_bulto ?? '',
      precio_deposito: p.precio_deposito ?? '',
      oferta: p.oferta ?? '',
    });
    setErrorFila('');
  }

  function cancelarEdicionFila() {
    setFilaEditando(null);
    setValoresFila({});
    setErrorFila('');
  }

  async function guardarFila(p: Producto) {
    setErrorFila('');
    setGuardandoFila(true);
    try {
      const cuerpo = {
        nombre: p.nombre,
        unidad_compra: p.unidad_compra,
        unidad_venta: p.unidad_venta,
        factor_conversion: Number(p.factor_conversion),
        precio_costo: Number(valoresFila.precio_costo),
        precio_minorista: Number(valoresFila.precio_minorista),
        precio_mayorista: Number(valoresFila.precio_mayorista),
        precio_traspaso: Number(valoresFila.precio_traspaso),
        precio_medio_bulto: valoresFila.precio_medio_bulto.trim() === '' ? null : Number(valoresFila.precio_medio_bulto),
        precio_bulto: valoresFila.precio_bulto.trim() === '' ? null : Number(valoresFila.precio_bulto),
        precio_deposito: valoresFila.precio_deposito.trim() === '' ? null : Number(valoresFila.precio_deposito),
        oferta: valoresFila.oferta.trim() === '' ? null : valoresFila.oferta.trim(),
        activo: p.activo,
      };
      await apiFetch(`/api/productos/${p.id}`, { method: 'PUT', body: JSON.stringify(cuerpo) });
      setFilaEditando(null);
      setValoresFila({});
      await cargar();
    } catch (err) {
      setErrorFila(err instanceof ApiError ? err.message : 'No se pudo guardar la fila');
    } finally {
      setGuardandoFila(false);
    }
  }

  function teclaCeldaFila(e: KeyboardEvent<HTMLInputElement>, p: Producto) {
    if (e.key === 'Enter') {
      e.preventDefault();
      guardarFila(p);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelarEdicionFila();
    }
    // Tab: comportamiento nativo del navegador (pasa a la siguiente celda editable del DOM).
  }

  async function abrirHistorial(p: Producto) {
    setHistorialDe(p);
    setCargandoHistorial(true);
    try {
      const data = await apiFetch<HistorialFila[]>(`/api/productos/${p.id}/historial`);
      setHistorial(data);
    } catch {
      setHistorial([]);
    } finally {
      setCargandoHistorial(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Productos</h1>
        <button type="button" className="btn btn-principal" onClick={abrirNuevo}>
          Nuevo
        </button>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="filtros-tablero">
            <input
              className="input-oscuro"
              type="search"
              placeholder="Buscar por nombre…"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
            <label className="filtros-tablero__checkbox">
              <input
                type="checkbox"
                checked={soloActivos}
                onChange={(e) => setSoloActivos(e.target.checked)}
              />
              Solo activos
            </label>
          </div>

          <div className="tabla-scroll">
            <table className="tabla-numeros tabla-numeros--compacta">
              <colgroup>
                <col style={{ width: '12%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '8%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Unid. compra</th>
                  <th>Unid. venta</th>
                  <th>Factor</th>
                  <th>Costo</th>
                  <th>Minorista</th>
                  <th>Mayorista</th>
                  <th>Traspaso</th>
                  <th>½ Bulto</th>
                  <th>Bulto</th>
                  <th>Depósito</th>
                  <th>Oferta</th>
                  <th>Stock C. Central</th>
                  <th>Activo</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((p) => {
                  const enEdicion = filaEditando === p.id;

                  function celdaPrecio(
                    campo:
                      | 'precio_costo'
                      | 'precio_minorista'
                      | 'precio_mayorista'
                      | 'precio_traspaso'
                      | 'precio_medio_bulto'
                      | 'precio_bulto'
                      | 'precio_deposito',
                    autoFocus = false
                  ) {
                    if (enEdicion) {
                      return (
                        <td className="celda-precio">
                          <input
                            className="input-celda"
                            type="number"
                            step="0.01"
                            min="0"
                            autoFocus={autoFocus}
                            value={valoresFila[campo] ?? ''}
                            onChange={(e) =>
                              setValoresFila((actual) => ({ ...actual, [campo]: e.target.value }))
                            }
                            onKeyDown={(e) => teclaCeldaFila(e, p)}
                          />
                        </td>
                      );
                    }
                    const valor = p[campo];
                    return <td className="celda-precio">{valor != null ? formatearPesos(valor) : '—'}</td>;
                  }

                  return (
                    <tr key={p.id} className={p.activo ? undefined : 'fila-inactiva'}>
                      <td>{p.nombre}</td>
                      <td>{p.unidad_compra}</td>
                      <td>{p.unidad_venta}</td>
                      <td>{formatoNumero(p.factor_conversion)}</td>
                      {celdaPrecio('precio_costo', true)}
                      {celdaPrecio('precio_minorista')}
                      {celdaPrecio('precio_mayorista')}
                      {celdaPrecio('precio_traspaso')}
                      {celdaPrecio('precio_medio_bulto')}
                      {celdaPrecio('precio_bulto')}
                      {celdaPrecio('precio_deposito')}
                      <td>
                        {enEdicion ? (
                          <input
                            className="input-celda"
                            type="text"
                            value={valoresFila.oferta ?? ''}
                            onChange={(e) =>
                              setValoresFila((actual) => ({ ...actual, oferta: e.target.value }))
                            }
                            onKeyDown={(e) => teclaCeldaFila(e, p)}
                            placeholder='p. ej. "3*3000"'
                          />
                        ) : (
                          p.oferta ?? '—'
                        )}
                      </td>
                      <td>
                        {stockPorProducto.has(p.id) ? (
                          <CantidadStock cantidad={stockPorProducto.get(p.id)!} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {p.activo ? '✓' : '—'}{' '}
                        {!enEdicion && (
                          <button
                            type="button"
                            className="btn-icono"
                            onClick={() => iniciarEdicionFila(p)}
                            title="Editar precios y oferta en línea"
                            aria-label="Editar precios y oferta en línea"
                          >
                            ✎
                          </button>
                        )}
                      </td>
                      <td className="tabla__acciones">
                        {enEdicion ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-secundario"
                              onClick={() => guardarFila(p)}
                              disabled={guardandoFila}
                              title="Guardar (Enter)"
                              aria-label="Guardar cambios de la fila"
                            >
                              {guardandoFila ? '…' : '✓'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secundario"
                              onClick={cancelarEdicionFila}
                              disabled={guardandoFila}
                              title="Cancelar (Esc)"
                              aria-label="Cancelar edición de la fila"
                            >
                              ×
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="btn btn-secundario" onClick={() => abrirEditar(p)}>
                              Editar
                            </button>
                            <button type="button" className="btn btn-secundario" onClick={() => abrirHistorial(p)}>
                              Historial
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {visibles.length === 0 && (
                  <tr>
                    <td colSpan={15}>No hay productos que coincidan con la búsqueda.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {errorFila && <p className="texto-error">{errorFila}</p>}

          <div className="paginacion">
            <button
              type="button"
              className="btn btn-secundario"
              onClick={() => setPagina((p) => Math.max(1, p - 1))}
              disabled={paginaActual <= 1}
            >
              Anterior
            </button>
            <span>
              Página {paginaActual} de {totalPaginas} ({filtrados.length} productos)
            </span>
            <button
              type="button"
              className="btn btn-secundario"
              onClick={() => setPagina((p) => Math.min(totalPaginas, p + 1))}
              disabled={paginaActual >= totalPaginas}
            >
              Siguiente
            </button>
          </div>
        </>
      )}

      {mostrarForm && (
        <Modal
          titulo={editando ? 'Editar producto' : 'Nuevo producto'}
          onCerrar={() => setMostrarForm(false)}
          ancho
        >
          <form className="form-panel form-panel--dos-columnas" onSubmit={guardar}>
            <label className="form-panel__ancho">
              Nombre
              <input
                value={form.nombre}
                onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                required
              />
            </label>
            <label>
              Unidad de compra
              <input
                value={form.unidad_compra}
                onChange={(e) => setForm({ ...form, unidad_compra: e.target.value })}
                placeholder="cajón, bolsa, jaula…"
                required
              />
            </label>
            <label>
              Unidad de venta
              <input
                value={form.unidad_venta}
                onChange={(e) => setForm({ ...form, unidad_venta: e.target.value })}
                placeholder="kg, unidad, atado…"
                required
              />
            </label>
            <label>
              Kg por cajón/bolsa
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={form.factor_conversion}
                onChange={(e) => setForm({ ...form, factor_conversion: e.target.value })}
                required
              />
            </label>
            <label>
              Costo
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_costo}
                onChange={(e) => setForm({ ...form, precio_costo: e.target.value })}
                required
              />
            </label>
            <label>
              Minorista
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_minorista}
                onChange={(e) => setForm({ ...form, precio_minorista: e.target.value })}
                required
              />
            </label>
            <label>
              Mayorista
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_mayorista}
                onChange={(e) => setForm({ ...form, precio_mayorista: e.target.value })}
                required
              />
            </label>
            <label>
              Traspaso
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_traspaso}
                onChange={(e) => setForm({ ...form, precio_traspaso: e.target.value })}
                required
              />
            </label>
            <label>
              ½ Bulto
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_medio_bulto}
                onChange={(e) => setForm({ ...form, precio_medio_bulto: e.target.value })}
                placeholder="sin cargar"
              />
            </label>
            <label>
              Bulto
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_bulto}
                onChange={(e) => setForm({ ...form, precio_bulto: e.target.value })}
                placeholder="sin cargar"
              />
            </label>
            <label>
              Depósito
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.precio_deposito}
                onChange={(e) => setForm({ ...form, precio_deposito: e.target.value })}
                placeholder="sin cargar"
              />
            </label>
            <label className="form-panel__ancho">
              Oferta
              <input
                value={form.oferta}
                onChange={(e) => setForm({ ...form, oferta: e.target.value })}
                placeholder='p. ej. "3*3000"'
              />
            </label>
            {editando && (
              <label className="form-panel__checkbox">
                <input
                  type="checkbox"
                  checked={form.activo}
                  onChange={(e) => setForm({ ...form, activo: e.target.checked })}
                />
                Activo (desmarcar da de baja — no se borra)
              </label>
            )}
            {errorForm && <p className="texto-error">{errorForm}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setMostrarForm(false)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-principal" disabled={guardando}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {historialDe && (
        <Modal
          titulo={`Historial de precios — ${historialDe.nombre}`}
          onCerrar={() => setHistorialDe(null)}
          ancho
        >
          {cargandoHistorial && <p>Cargando…</p>}
          {!cargandoHistorial && historial.length === 0 && (
            <p>Todavía no hay cambios de precio registrados para este producto.</p>
          )}
          {!cargandoHistorial && historial.length > 0 && (
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Campo</th>
                  <th>Anterior</th>
                  <th>Nuevo</th>
                  <th>Usuario</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {historial.map((h) => (
                  <tr key={h.id}>
                    <td>{ETIQUETA_CAMPO[h.campo] ?? h.campo}</td>
                    <td className="celda-precio">{formatearPesos(h.valor_anterior)}</td>
                    <td className="celda-precio">{formatearPesos(h.valor_nuevo)}</td>
                    <td>{h.usuario_nombre}</td>
                    <td>{formatoFecha(h.fecha_hora)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Modal>
      )}
    </section>
  );
}
