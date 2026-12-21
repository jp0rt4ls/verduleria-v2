import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha, formatoNumero, formatearPesos } from '../../utilidades/formato';
import { productosParaBuscador } from '../../utilidades/productos';
import { Selector } from '../../componentes/Selector';

interface Sucursal {
  id: number;
  nombre: string;
  es_central: boolean;
  activa: boolean;
  tipo: 'deposito' | 'local';
}

interface Producto {
  id: number;
  nombre: string;
  unidad_venta: string;
  ingreso_semanal_bultos: string | null;
  activo: boolean;
}

interface FilaSemana {
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  importe: string;
}

interface RespuestaSemana {
  productos: FilaSemana[];
  total: number;
}

interface MermaPendiente {
  id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad: string;
  motivo: string;
  sucursal_nombre: string;
  cargado_por_nombre: string;
  fecha_hora: string;
}

const ETIQUETA_MOTIVO: Record<string, string> = {
  se_paso: 'Se pasó',
  vino_mal: 'Vino mal',
  se_rompio: 'Se rompió',
};

export default function Merma() {
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [sucursalId, setSucursalId] = useState<number | 'todas'>('todas');

  const [semana, setSemana] = useState<RespuestaSemana>({ productos: [], total: 0 });
  const [cargandoSemana, setCargandoSemana] = useState(true);
  const [errorSemana, setErrorSemana] = useState('');

  const [pendientes, setPendientes] = useState<MermaPendiente[]>([]);
  const [cargandoPendientes, setCargandoPendientes] = useState(true);
  const [errorPendientes, setErrorPendientes] = useState('');
  const [resolviendoId, setResolviendoId] = useState<number | null>(null);

  // "Se tira" para Dueño/Admin (F1): en cualquier sucursal, incluido el
  // depósito. Nace confirmada — ver POST /api/merma.
  const [productos, setProductos] = useState<Producto[]>([]);
  const [sucursalRegistroId, setSucursalRegistroId] = useState<number | ''>('');
  const [busquedaRegistro, setBusquedaRegistro] = useState('');
  const [productoRegistroId, setProductoRegistroId] = useState<number | null>(null);
  const [cantidadRegistro, setCantidadRegistro] = useState('');
  const [motivoRegistro, setMotivoRegistro] = useState<'se_paso' | 'vino_mal' | 'se_rompio' | ''>('');
  const [guardandoRegistro, setGuardandoRegistro] = useState(false);
  const [errorRegistro, setErrorRegistro] = useState('');
  const [avisoRegistro, setAvisoRegistro] = useState('');

  const productosFiltrados = useMemo(
    () => productosParaBuscador(productos, busquedaRegistro),
    [productos, busquedaRegistro]
  );

  useEffect(() => {
    apiFetch<Sucursal[]>('/api/sucursales')
      .then((data) => {
        setSucursales(data);
        const central = data.find((s) => s.es_central);
        if (central) setSucursalRegistroId(central.id);
      })
      .catch(() => setSucursales([]));
    apiFetch<Producto[]>('/api/productos')
      .then((data) => setProductos(data.filter((p) => p.activo)))
      .catch(() => setProductos([]));
    cargarPendientes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function registrarMerma(e: FormEvent) {
    e.preventDefault();
    setErrorRegistro('');
    setAvisoRegistro('');
    if (!sucursalRegistroId) {
      setErrorRegistro('Elegí una sucursal');
      return;
    }
    if (!productoRegistroId) {
      setErrorRegistro('Elegí un producto');
      return;
    }
    const cantidadNum = Number(cantidadRegistro);
    if (!cantidadRegistro || !(cantidadNum > 0)) {
      setErrorRegistro('La cantidad tiene que ser mayor a cero');
      return;
    }
    if (!motivoRegistro) {
      setErrorRegistro('Elegí el motivo');
      return;
    }

    setGuardandoRegistro(true);
    try {
      await apiFetch('/api/merma', {
        method: 'POST',
        body: JSON.stringify({
          sucursal_id: sucursalRegistroId,
          producto_id: productoRegistroId,
          cantidad: cantidadNum,
          motivo: motivoRegistro,
        }),
      });
      setAvisoRegistro('Merma registrada (ya confirmada)');
      setProductoRegistroId(null);
      setCantidadRegistro('');
      setMotivoRegistro('');
      setBusquedaRegistro('');
      await cargarSemana();
    } catch (err) {
      setErrorRegistro(err instanceof ApiError ? err.message : 'No se pudo registrar la merma');
    } finally {
      setGuardandoRegistro(false);
    }
  }

  useEffect(() => {
    cargarSemana();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucursalId]);

  async function cargarSemana() {
    setCargandoSemana(true);
    setErrorSemana('');
    try {
      const ruta =
        sucursalId === 'todas' ? '/api/merma/semana' : `/api/merma/semana?sucursal_id=${sucursalId}`;
      const data = await apiFetch<RespuestaSemana>(ruta);
      setSemana(data);
    } catch (err) {
      setErrorSemana(
        err instanceof ApiError ? err.message : 'No se pudo cargar la merma de la semana'
      );
    } finally {
      setCargandoSemana(false);
    }
  }

  // Independiente del selector de sucursal: siempre todas, como pide el paquete.
  async function cargarPendientes() {
    setCargandoPendientes(true);
    setErrorPendientes('');
    try {
      const data = await apiFetch<MermaPendiente[]>('/api/merma?estado=pendiente');
      setPendientes(data);
    } catch (err) {
      setErrorPendientes(
        err instanceof ApiError ? err.message : 'No se pudieron cargar las mermas pendientes'
      );
    } finally {
      setCargandoPendientes(false);
    }
  }

  async function resolver(id: number, accion: 'confirmar' | 'rechazar') {
    setResolviendoId(id);
    setErrorPendientes('');
    try {
      await apiFetch(`/api/merma/${id}/${accion}`, { method: 'PUT' });
      await Promise.all([cargarPendientes(), cargarSemana()]);
    } catch (err) {
      setErrorPendientes(err instanceof ApiError ? err.message : 'No se pudo resolver la merma');
    } finally {
      setResolviendoId(null);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Merma de la semana</h1>
        <Selector
          value={sucursalId}
          onChange={(e) =>
            setSucursalId(e.target.value === 'todas' ? 'todas' : Number(e.target.value))
          }
        >
          <option value="todas">Todas las sucursales</option>
          {sucursales.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nombre}
              {s.tipo === 'deposito' ? ' (Depósito)' : ''}
            </option>
          ))}
        </Selector>
      </div>

      {errorSemana && <p className="texto-error">{errorSemana}</p>}

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Se tira (cualquier sucursal)</h2>
        <form className="form-panel" style={{ gap: 12 }} onSubmit={registrarMerma}>
          <label style={{ color: 'var(--dtinta)' }}>
            Sucursal
            <Selector
              value={sucursalRegistroId}
              onChange={(e) =>
                setSucursalRegistroId(e.target.value === '' ? '' : Number(e.target.value))
              }
            >
              <option value="">Elegí una sucursal…</option>
              {sucursales.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nombre}
                  {s.tipo === 'deposito' ? ' (Depósito)' : ''}
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Producto
            <input
              className="input-oscuro"
              type="text"
              placeholder="Buscar producto…"
              value={busquedaRegistro}
              onChange={(e) => setBusquedaRegistro(e.target.value)}
            />
            <Selector
              style={{ marginTop: 8 }}
              value={productoRegistroId ?? ''}
              onChange={(e) => setProductoRegistroId(e.target.value === '' ? null : Number(e.target.value))}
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
              value={cantidadRegistro}
              onChange={(e) => setCantidadRegistro(e.target.value)}
            />
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Motivo
            <Selector
              value={motivoRegistro}
              onChange={(e) => setMotivoRegistro(e.target.value as typeof motivoRegistro)}
            >
              <option value="">Elegí el motivo…</option>
              {Object.entries(ETIQUETA_MOTIVO).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </Selector>
          </label>
          {errorRegistro && <p className="texto-error">{errorRegistro}</p>}
          {avisoRegistro && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoRegistro}</p>}
          <button type="submit" className="btn btn-principal" disabled={guardandoRegistro}>
            {guardandoRegistro ? 'Registrando…' : 'Registrar merma'}
          </button>
        </form>
      </div>

      <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--critico)' }}>
        <h2 style={{ color: 'var(--dtinta)' }}>Total de la semana</h2>
        <p
          style={{
            fontSize: '2.2rem',
            fontFamily: 'var(--display)',
            fontWeight: 700,
            color: 'var(--dtinta)',
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            margin: 0,
          }}
        >
          {cargandoSemana ? 'Cargando…' : formatearPesos(semana.total)}
        </p>
      </div>

      <div className="tabla-scroll" style={{ marginTop: 16 }}>
        <table className="tabla-numeros">
          <thead>
            <tr>
              <th>Producto</th>
              <th>Cantidad</th>
              <th>Unidad</th>
              <th>Importe</th>
            </tr>
          </thead>
          <tbody>
            {semana.productos.map((f) => (
              <tr key={f.producto_id}>
                <td>{f.producto_nombre}</td>
                <td>{formatoNumero(f.cantidad)}</td>
                <td>{f.unidad_venta}</td>
                <td className="celda-precio">{formatearPesos(f.importe)}</td>
              </tr>
            ))}
            {!cargandoSemana && semana.productos.length === 0 && (
              <tr>
                <td colSpan={4}>Sin merma confirmada en los últimos 7 días.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="seccion__cabecera" style={{ marginTop: 28 }}>
        <h1>Merma por confirmar (todas las sucursales)</h1>
      </div>
      {errorPendientes && <p className="texto-error">{errorPendientes}</p>}
      {!cargandoPendientes && pendientes.length === 0 && !errorPendientes && (
        <p>No hay merma pendiente de confirmar en ninguna sucursal.</p>
      )}
      {pendientes.length > 0 && (
        <div className="tabla-scroll">
          <table className="tabla-numeros">
            <thead>
              <tr>
                <th>Sucursal</th>
                <th>Producto</th>
                <th>Cantidad</th>
                <th>Motivo</th>
                <th>Cargó</th>
                <th>Fecha</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pendientes.map((m) => (
                <tr key={m.id}>
                  <td>{m.sucursal_nombre}</td>
                  <td>{m.producto_nombre}</td>
                  <td>
                    {formatoNumero(m.cantidad)} {m.unidad_venta}
                  </td>
                  <td>{ETIQUETA_MOTIVO[m.motivo] ?? m.motivo}</td>
                  <td>{m.cargado_por_nombre}</td>
                  <td>{formatoFecha(m.fecha_hora)}</td>
                  <td className="tabla__acciones">
                    <button
                      type="button"
                      className="btn btn-principal"
                      disabled={resolviendoId === m.id}
                      onClick={() => resolver(m.id, 'confirmar')}
                    >
                      Confirmar
                    </button>
                    <button
                      type="button"
                      className="btn btn-anular"
                      disabled={resolviendoId === m.id}
                      onClick={() => resolver(m.id, 'rechazar')}
                    >
                      Rechazar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
