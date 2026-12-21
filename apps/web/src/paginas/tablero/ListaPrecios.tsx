import { useEffect, useMemo, useState } from 'react';
import { apiFetch, apiFetchBlob, ApiError } from '../../api/cliente';
import { formatoFecha, formatoNumero, formatearPesos } from '../../utilidades/formato';
import {
  descargarBlob,
  generarArchivosListaPrecios,
  generarImagenListaPrecios,
} from '../../utilidades/listaPrecios';

interface Producto {
  id: number;
  nombre: string;
  factor_conversion: string;
  precio_minorista: string;
  precio_medio_bulto: string | null;
  precio_bulto: string | null;
  precio_deposito: string | null;
  oferta: string | null;
  activo: boolean;
}

// F4 [#5]: una fila del historial de "Guardar en historial".
interface ListaPreciosGuardada {
  id: number;
  fecha: string;
  generada_por_nombre: string;
  cantidad_productos: number;
  creado_en: string;
}

const POR_PAGINA = 30;

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

// R4: reemplaza la planilla de Excel "LISTA DE PRECIOS" que se mandaba
// cada semana. El Dueño/Admin elige qué productos entran (por defecto, los
// activos que ya tienen un precio minorista cargado — "activos con precio
// por defecto", tal como pide el paquete) y genera un PDF imprimible (con
// el diálogo de impresión del navegador, que ya sabe guardar como PDF: no
// hace falta agregar una librería nueva) y una imagen vertical para
// WhatsApp (canvas, ver utilidades/listaPrecios.ts). Todo sale de GET
// /api/productos, que ya trae estas columnas desde R0/R2.
// F4 [#5]: "Guardar en historial" arma un PDF propio (mismo canvas, envuelto
// a mano como un PDF de una página, sin librerías — ver
// utilidades/listaPrecios.ts) más la misma imagen, y los manda a
// GET/POST /api/listas-precios para poder volver a bajar una lista anterior.
export default function ListaPrecios() {
  const [productos, setProductos] = useState<Producto[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [fecha, setFecha] = useState(hoyISO());
  const [busqueda, setBusqueda] = useState('');
  const [pagina, setPagina] = useState(1);
  const [seleccionados, setSeleccionados] = useState<Set<number>>(new Set());

  const [generandoImagen, setGenerandoImagen] = useState(false);
  const [avisoImagen, setAvisoImagen] = useState('');
  const [errorImagen, setErrorImagen] = useState('');

  // F4 [#5]: historial de listas guardadas.
  const [historial, setHistorial] = useState<ListaPreciosGuardada[]>([]);
  const [cargandoHistorial, setCargandoHistorial] = useState(true);
  const [errorHistorial, setErrorHistorial] = useState('');
  const [guardandoHistorial, setGuardandoHistorial] = useState(false);
  const [descargandoId, setDescargandoId] = useState<number | null>(null);

  async function cargarHistorial() {
    setCargandoHistorial(true);
    setErrorHistorial('');
    try {
      const data = await apiFetch<ListaPreciosGuardada[]>('/api/listas-precios');
      setHistorial(data);
    } catch (err) {
      setErrorHistorial(err instanceof ApiError ? err.message : 'No se pudo cargar el historial');
    } finally {
      setCargandoHistorial(false);
    }
  }

  useEffect(() => {
    cargarHistorial();
  }, []);

  useEffect(() => {
    async function cargar() {
      setCargando(true);
      setError('');
      try {
        const data = await apiFetch<Producto[]>('/api/productos');
        const activos = data.filter((p) => p.activo);
        setProductos(activos);
        // Selección por defecto: activos con precio minorista cargado.
        setSeleccionados(
          new Set(activos.filter((p) => Number(p.precio_minorista) > 0).map((p) => p.id))
        );
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los productos');
      } finally {
        setCargando(false);
      }
    }
    cargar();
  }, []);

  useEffect(() => {
    setPagina(1);
  }, [busqueda]);

  const filtrados = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    if (!texto) return productos;
    return productos.filter((p) => p.nombre.toLowerCase().includes(texto));
  }, [productos, busqueda]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const paginaActual = Math.min(pagina, totalPaginas);
  const visibles = filtrados.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA);

  const productosSeleccionados = useMemo(
    () => productos.filter((p) => seleccionados.has(p.id)),
    [productos, seleccionados]
  );

  function alternar(id: number) {
    setSeleccionados((actual) => {
      const nuevo = new Set(actual);
      if (nuevo.has(id)) nuevo.delete(id);
      else nuevo.add(id);
      return nuevo;
    });
  }

  function marcarVisibles(marcar: boolean) {
    setSeleccionados((actual) => {
      const nuevo = new Set(actual);
      for (const p of visibles) {
        if (marcar) nuevo.add(p.id);
        else nuevo.delete(p.id);
      }
      return nuevo;
    });
  }

  function imprimir() {
    window.print();
  }

  async function generarImagen() {
    setErrorImagen('');
    setAvisoImagen('');
    if (productosSeleccionados.length === 0) {
      setErrorImagen('Elegí al menos un producto');
      return;
    }
    setGenerandoImagen(true);
    try {
      const blob = await generarImagenListaPrecios(productosSeleccionados, fecha);
      descargarBlob(blob, `lista-precios-${fecha}.png`);
      setAvisoImagen('Imagen descargada');
    } catch {
      setErrorImagen('No se pudo generar la imagen');
    } finally {
      setGenerandoImagen(false);
    }
  }

  // F4 [#5]: arma el PDF y la imagen (mismo dibujo que "Imprimir" y
  // "Descargar imagen") y los manda al historial — no reemplaza esos dos
  // botones, es un tercero: "quedó guardada, la puedo volver a bajar".
  async function guardarEnHistorial() {
    setErrorImagen('');
    setAvisoImagen('');
    if (productosSeleccionados.length === 0) {
      setErrorImagen('Elegí al menos un producto');
      return;
    }
    setGuardandoHistorial(true);
    try {
      const { imagen, pdf } = await generarArchivosListaPrecios(productosSeleccionados, fecha);
      await apiFetch('/api/listas-precios', {
        method: 'POST',
        body: JSON.stringify({
          fecha,
          productos_json: productosSeleccionados.map((p) => ({ id: p.id, nombre: p.nombre })),
          pdf,
          imagen,
        }),
      });
      setAvisoImagen('Lista guardada en el historial');
      await cargarHistorial();
    } catch (err) {
      setErrorImagen(err instanceof ApiError ? err.message : 'No se pudo guardar la lista en el historial');
    } finally {
      setGuardandoHistorial(false);
    }
  }

  async function descargarDelHistorial(id: number, tipo: 'pdf' | 'imagen') {
    setDescargandoId(id);
    setErrorHistorial('');
    try {
      const url = await apiFetchBlob(`/api/listas-precios/${id}/${tipo}`);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lista-precios-${id}.${tipo === 'pdf' ? 'pdf' : 'png'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setErrorHistorial('No se pudo descargar ese archivo');
    } finally {
      setDescargandoId(null);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Lista de precios</h1>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="filtros-tablero">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dtinta)' }}>
              Fecha
              <input
                className="input-oscuro"
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
              />
            </label>
            <input
              className="input-oscuro"
              type="search"
              placeholder="Buscar por nombre…"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
            <button type="button" className="btn btn-secundario" onClick={() => marcarVisibles(true)}>
              Marcar visibles
            </button>
            <button type="button" className="btn btn-secundario" onClick={() => marcarVisibles(false)}>
              Desmarcar visibles
            </button>
          </div>

          <p style={{ color: 'var(--dtinta2)' }}>
            {productosSeleccionados.length} producto(s) elegidos para la lista.
          </p>

          <div className="tabla-scroll">
            <table className="tabla-numeros tabla-numeros--compacta">
              <thead>
                <tr>
                  <th></th>
                  <th>Producto</th>
                  <th>Kg</th>
                  <th>Oferta</th>
                  <th>X Kg</th>
                  <th>½ Bulto</th>
                  <th>Bulto</th>
                  <th>En Dep.</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={seleccionados.has(p.id)}
                        onChange={() => alternar(p.id)}
                        aria-label={`Incluir ${p.nombre}`}
                      />
                    </td>
                    <td>{p.nombre}</td>
                    <td>{formatoNumero(p.factor_conversion)}</td>
                    <td>{p.oferta ?? '—'}</td>
                    <td className="celda-precio">{formatearPesos(p.precio_minorista)}</td>
                    <td className="celda-precio">
                      {p.precio_medio_bulto != null ? formatearPesos(p.precio_medio_bulto) : '—'}
                    </td>
                    <td className="celda-precio">
                      {p.precio_bulto != null ? formatearPesos(p.precio_bulto) : '—'}
                    </td>
                    <td className="celda-precio">
                      {p.precio_deposito != null ? formatearPesos(p.precio_deposito) : '—'}
                    </td>
                  </tr>
                ))}
                {visibles.length === 0 && (
                  <tr>
                    <td colSpan={8}>No hay productos que coincidan con la búsqueda.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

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

          <div className="form-panel__acciones" style={{ justifyContent: 'flex-start', marginTop: 20 }}>
            <button type="button" className="btn btn-principal" onClick={imprimir}>
              Imprimir / PDF
            </button>
            <button
              type="button"
              className="btn btn-secundario"
              onClick={generarImagen}
              disabled={generandoImagen}
            >
              {generandoImagen ? 'Generando…' : 'Descargar imagen (WhatsApp)'}
            </button>
            <button
              type="button"
              className="btn btn-secundario"
              onClick={guardarEnHistorial}
              disabled={guardandoHistorial}
            >
              {guardandoHistorial ? 'Guardando…' : 'Guardar en historial'}
            </button>
          </div>
          {errorImagen && <p className="texto-error">{errorImagen}</p>}
          {avisoImagen && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoImagen}</p>}

          {/* F4 [#5]: historial de listas guardadas — volver a bajar una anterior. */}
          <div
            className="panel-seccion"
            style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)', marginTop: 24 }}
          >
            <h2 style={{ color: 'var(--dtinta)' }}>Historial de listas guardadas</h2>
            {cargandoHistorial && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}
            {errorHistorial && <p className="texto-error">{errorHistorial}</p>}
            {!cargandoHistorial && !errorHistorial && (
              <div className="tabla-scroll">
                <table className="tabla-numeros">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Generada por</th>
                      <th>Productos</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {historial.map((h) => (
                      <tr key={h.id}>
                        <td>{formatoFecha(h.fecha)}</td>
                        <td>{h.generada_por_nombre}</td>
                        <td>{h.cantidad_productos}</td>
                        <td className="tabla__acciones">
                          <button
                            type="button"
                            className="btn btn-secundario"
                            disabled={descargandoId === h.id}
                            onClick={() => descargarDelHistorial(h.id, 'pdf')}
                          >
                            PDF
                          </button>
                          <button
                            type="button"
                            className="btn btn-secundario"
                            disabled={descargandoId === h.id}
                            onClick={() => descargarDelHistorial(h.id, 'imagen')}
                          >
                            Imagen
                          </button>
                        </td>
                      </tr>
                    ))}
                    {historial.length === 0 && (
                      <tr>
                        <td colSpan={4}>Todavía no se guardó ninguna lista.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Contenido imprimible: oculto en pantalla, visible solo al imprimir
          (ver .lista-precios-imprimir en global.css). Mismo orden de
          columnas que la hoja LISTA DE PRECIOS del negocio. */}
      <div className="lista-precios-imprimir">
        <div className="lista-precios-imprimir__cabecera">
          <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="lista-precios-imprimir__logo" />
          <h2 className="lista-precios-imprimir__titulo">Lista de precios</h2>
          <p className="lista-precios-imprimir__fecha">
            {new Date(`${fecha}T00:00:00`).toLocaleDateString('es-AR')}
          </p>
        </div>
        <table>
          <thead>
            <tr>
              <th>Producto</th>
              <th>Kg</th>
              <th>Oferta</th>
              <th>X Kg</th>
              <th>½ Bulto</th>
              <th>Bulto</th>
              <th>En Dep.</th>
            </tr>
          </thead>
          <tbody>
            {productosSeleccionados.map((p) => (
              <tr key={p.id}>
                <td>{p.nombre}</td>
                <td>{formatoNumero(p.factor_conversion)}</td>
                <td>{p.oferta ?? '—'}</td>
                <td>{formatearPesos(p.precio_minorista)}</td>
                <td>{p.precio_medio_bulto != null ? formatearPesos(p.precio_medio_bulto) : '—'}</td>
                <td>{p.precio_bulto != null ? formatearPesos(p.precio_bulto) : '—'}</td>
                <td>{p.precio_deposito != null ? formatearPesos(p.precio_deposito) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
