import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { apiFetch, apiFetchBlob, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { comprimirFoto, bytesDeBase64, type FotoComprimida } from '../../utilidades/imagen';
import { formatoFecha, formatearPesos } from '../../utilidades/formato';
import { Selector } from '../../componentes/Selector';

interface Sucursal {
  id: number;
  nombre: string;
}

interface Gasto {
  id: number;
  fecha: string;
  tipo: 'general' | 'variable';
  categoria: string;
  importe: string;
  descripcion: string | null;
  sucursal_id: number | null;
  sucursal_nombre: string | null;
  cargado_por_nombre: string;
  creado_en: string;
  comprobante_id: number | null;
  anulado: boolean;
  anulado_por_nombre: string | null;
  anulado_en: string | null;
  motivo_anulacion: string | null;
}

const ETIQUETA_TIPO: Record<string, string> = {
  general: 'General',
  variable: 'Variable',
};

const CATEGORIAS = [
  'alquiler',
  'sueldos',
  'servicios',
  'combustible',
  'flete',
  'mantenimiento',
  'otro',
] as const;

const ETIQUETA_CATEGORIA: Record<string, string> = {
  alquiler: 'Alquiler',
  sueldos: 'Sueldos',
  servicios: 'Servicios',
  combustible: 'Combustible',
  flete: 'Flete',
  mantenimiento: 'Mantenimiento',
  otro: 'Otro',
};

const MAX_COMPROBANTE_BYTES = 3 * 1024 * 1024;

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function mesActual(): string {
  return hoyISO().slice(0, 7);
}

// "2026-09" -> [desde, hasta] del mes calendario completo.
function rangoDelMes(mes: string): { desde: string; hasta: string } {
  const [anioStr, mesStr] = mes.split('-');
  const anio = Number(anioStr);
  const mesNum = Number(mesStr);
  const ultimoDia = new Date(anio, mesNum, 0).getDate();
  return {
    desde: `${anioStr}-${mesStr}-01`,
    hasta: `${anioStr}-${mesStr}-${String(ultimoDia).padStart(2, '0')}`,
  };
}

// R5 — "Gastos" del Dueño/Admin: carga mínima (general/variable, con
// categoría) y lista del mes con totales por tipo y categoría. Sin caja
// todavía (S9 la integra a caja_movimientos); acá solo queda registrado el
// gasto, nunca se borra, se anula con motivo.
export default function Gastos() {
  const [mes, setMes] = useState(mesActual());
  // F4 [#8]: filtro por sucursal, además de mes — vacío = todas (general +
  // cada sucursal), igual criterio que "General del negocio" del formulario.
  const [filtroSucursalId, setFiltroSucursalId] = useState<number | ''>('');
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [gastos, setGastos] = useState<Gasto[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [fecha, setFecha] = useState(hoyISO());
  const [tipo, setTipo] = useState<'general' | 'variable'>('general');
  const [categoria, setCategoria] = useState<(typeof CATEGORIAS)[number]>('otro');
  const [importe, setImporte] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [sucursalId, setSucursalId] = useState<number | ''>('');
  const [comprobante, setComprobante] = useState<FotoComprimida | null>(null);
  const [procesandoComprobante, setProcesandoComprobante] = useState(false);
  const [errorComprobante, setErrorComprobante] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [avisoForm, setAvisoForm] = useState('');

  const [anulando, setAnulando] = useState<Gasto | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [errorAnular, setErrorAnular] = useState('');
  const [guardandoAnular, setGuardandoAnular] = useState(false);

  useEffect(() => {
    apiFetch<Sucursal[]>('/api/sucursales')
      .then(setSucursales)
      .catch(() => setSucursales([]));
  }, []);

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mes, filtroSucursalId]);

  async function cargar() {
    setCargando(true);
    setError('');
    const { desde, hasta } = rangoDelMes(mes);
    const filtroSucursal = filtroSucursalId === '' ? '' : `&sucursal_id=${filtroSucursalId}`;
    try {
      const data = await apiFetch<Gasto[]>(`/api/gastos?desde=${desde}&hasta=${hasta}${filtroSucursal}`);
      setGastos(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los gastos');
    } finally {
      setCargando(false);
    }
  }

  const { totalMes, porTipo, porCategoria, porSucursal } = useMemo(() => {
    const vigentes = gastos.filter((g) => !g.anulado);
    const porTipoAcc: Record<string, number> = {};
    const porCategoriaAcc: Record<string, number> = {};
    const porSucursalAcc: Record<string, number> = {};
    let total = 0;
    for (const g of vigentes) {
      const importeNum = Number(g.importe);
      total += importeNum;
      porTipoAcc[g.tipo] = (porTipoAcc[g.tipo] ?? 0) + importeNum;
      porCategoriaAcc[g.categoria] = (porCategoriaAcc[g.categoria] ?? 0) + importeNum;
      const claveSucursal = g.sucursal_nombre ?? 'General del negocio';
      porSucursalAcc[claveSucursal] = (porSucursalAcc[claveSucursal] ?? 0) + importeNum;
    }
    return { totalMes: total, porTipo: porTipoAcc, porCategoria: porCategoriaAcc, porSucursal: porSucursalAcc };
  }, [gastos]);

  async function elegirComprobante(archivo: File | undefined) {
    setErrorComprobante('');
    if (!archivo) return;
    setProcesandoComprobante(true);
    try {
      const comprimida = await comprimirFoto(archivo);
      if (bytesDeBase64(comprimida.datos_base64) > MAX_COMPROBANTE_BYTES) {
        setErrorComprobante('El comprobante sigue pesando más de 3 MB, probá con otra foto');
        return;
      }
      setComprobante(comprimida);
    } catch {
      setErrorComprobante('No se pudo procesar la foto del comprobante');
    } finally {
      setProcesandoComprobante(false);
    }
  }

  async function registrarGasto(e: FormEvent) {
    e.preventDefault();
    setErrorForm('');
    setAvisoForm('');
    const importeNum = Number(importe);
    if (!importe || !(importeNum > 0)) {
      setErrorForm('El importe tiene que ser mayor a cero');
      return;
    }
    if (!fecha) {
      setErrorForm('Falta la fecha');
      return;
    }

    setGuardando(true);
    try {
      await apiFetch('/api/gastos', {
        method: 'POST',
        body: JSON.stringify({
          fecha,
          tipo,
          categoria,
          importe: importeNum,
          descripcion: descripcion.trim() || null,
          sucursal_id: sucursalId === '' ? null : sucursalId,
          comprobante,
        }),
      });
      setAvisoForm('Gasto registrado');
      setImporte('');
      setDescripcion('');
      setSucursalId('');
      setComprobante(null);
      setTipo('general');
      setCategoria('otro');
      setFecha(hoyISO());
      // Si el gasto cae en el mes que se está mirando, refresca la lista.
      if (fecha.slice(0, 7) === mes) {
        await cargar();
      } else {
        setMes(fecha.slice(0, 7));
      }
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo registrar el gasto');
    } finally {
      setGuardando(false);
    }
  }

  async function confirmarAnulacion() {
    if (!anulando) return;
    const motivo = motivoAnulacion.trim();
    if (!motivo) {
      setErrorAnular('Contá el motivo de la anulación');
      return;
    }
    setErrorAnular('');
    setGuardandoAnular(true);
    try {
      await apiFetch(`/api/gastos/${anulando.id}/anular`, {
        method: 'POST',
        body: JSON.stringify({ motivo }),
      });
      setAnulando(null);
      setMotivoAnulacion('');
      await cargar();
    } catch (err) {
      setErrorAnular(err instanceof ApiError ? err.message : 'No se pudo anular el gasto');
    } finally {
      setGuardandoAnular(false);
    }
  }

  async function verComprobante(id: number) {
    try {
      const url = await apiFetchBlob(`/api/adjuntos/${id}`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      setError('No se pudo abrir el comprobante');
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Gastos</h1>
        <input
          className="input-oscuro"
          type="month"
          value={mes}
          onChange={(e) => setMes(e.target.value)}
        />
        <Selector
          value={filtroSucursalId}
          onChange={(e) => setFiltroSucursalId(e.target.value === '' ? '' : Number(e.target.value))}
        >
          <option value="">Todas las sucursales</option>
          {sucursales.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nombre}
            </option>
          ))}
        </Selector>
      </div>

      <div
        className="panel-seccion"
        style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}
      >
        <h2 style={{ color: 'var(--dtinta)' }}>Cargar gasto</h2>
        <form className="form-panel form-panel--dos-columnas" onSubmit={registrarGasto}>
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
            Tipo
            <Selector
              value={tipo}
              onChange={(e) => setTipo(e.target.value as 'general' | 'variable')}
            >
              <option value="general">General</option>
              <option value="variable">Variable</option>
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Categoría
            <Selector
              value={categoria}
              onChange={(e) => setCategoria(e.target.value as (typeof CATEGORIAS)[number])}
            >
              {CATEGORIAS.map((c) => (
                <option key={c} value={c}>
                  {ETIQUETA_CATEGORIA[c]}
                </option>
              ))}
            </Selector>
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Importe
            <input
              className="input-oscuro"
              type="number"
              step="0.01"
              min="0"
              placeholder="p. ej. 500000"
              value={importe}
              onChange={(e) => setImporte(e.target.value)}
            />
          </label>
          <label style={{ color: 'var(--dtinta)' }}>
            Sucursal (opcional — vacío = general del negocio)
            <Selector
              value={sucursalId}
              onChange={(e) => setSucursalId(e.target.value === '' ? '' : Number(e.target.value))}
            >
              <option value="">General del negocio</option>
              {sucursales.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nombre}
                </option>
              ))}
            </Selector>
          </label>
          <label className="form-panel__ancho" style={{ color: 'var(--dtinta)' }}>
            Descripción (opcional)
            <input
              className="input-oscuro"
              type="text"
              placeholder="p. ej. alquiler de septiembre"
              value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
            />
          </label>
          <label className="form-panel__ancho" style={{ color: 'var(--dtinta)' }}>
            Comprobante (opcional)
            <input
              type="file"
              accept="image/*"
              onChange={(e) => elegirComprobante(e.target.files?.[0])}
            />
          </label>
          {procesandoComprobante && <p className="form-panel__ancho">Procesando comprobante…</p>}
          {comprobante && (
            <p className="form-panel__ancho" style={{ color: 'var(--dtinta)' }}>
              Comprobante listo: {comprobante.nombre}{' '}
              <button type="button" className="btn btn-secundario" onClick={() => setComprobante(null)}>
                Sacar
              </button>
            </p>
          )}
          {errorComprobante && <p className="texto-error form-panel__ancho">{errorComprobante}</p>}
          {errorForm && <p className="texto-error">{errorForm}</p>}
          {avisoForm && <p style={{ color: 'var(--ok)', fontWeight: 700 }}>{avisoForm}</p>}
          <div className="form-panel__acciones">
            <button type="submit" className="btn btn-principal" disabled={guardando}>
              {guardando ? 'Registrando…' : 'Registrar gasto'}
            </button>
          </div>
        </form>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div
            className="panel-seccion"
            style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}
          >
            <h2 style={{ color: 'var(--dtinta)' }}>Total del mes: {formatearPesos(totalMes)}</h2>
            <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', color: 'var(--dtinta)' }}>
              <div>
                <strong>Por tipo</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {Object.entries(ETIQUETA_TIPO).map(([clave, etiqueta]) => (
                    <li key={clave}>
                      {etiqueta}: {formatearPesos(porTipo[clave] ?? 0)}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <strong>Por categoría</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {CATEGORIAS.filter((c) => (porCategoria[c] ?? 0) > 0).map((c) => (
                    <li key={c}>
                      {ETIQUETA_CATEGORIA[c]}: {formatearPesos(porCategoria[c] ?? 0)}
                    </li>
                  ))}
                  {Object.keys(porCategoria).length === 0 && <li>Sin gastos este mes.</li>}
                </ul>
              </div>
              <div>
                <strong>Por sucursal</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {Object.entries(porSucursal).map(([nombre, importeSucursal]) => (
                    <li key={nombre}>
                      {nombre}: {formatearPesos(importeSucursal)}
                    </li>
                  ))}
                  {Object.keys(porSucursal).length === 0 && <li>Sin gastos este mes.</li>}
                </ul>
              </div>
            </div>
          </div>

          <div className="tabla-scroll">
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tipo</th>
                  <th>Categoría</th>
                  <th>Importe</th>
                  <th>Descripción</th>
                  <th>Sucursal</th>
                  <th>Cargado por</th>
                  <th>Comprobante</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {gastos.map((g) => (
                  <tr key={g.id} className={g.anulado ? 'fila-inactiva' : ''}>
                    <td>{formatoFecha(g.fecha)}</td>
                    <td>{ETIQUETA_TIPO[g.tipo] ?? g.tipo}</td>
                    <td>{ETIQUETA_CATEGORIA[g.categoria] ?? g.categoria}</td>
                    <td className="celda-precio">{formatearPesos(g.importe)}</td>
                    <td>{g.descripcion ?? '—'}</td>
                    <td>{g.sucursal_nombre ?? 'General'}</td>
                    <td>{g.cargado_por_nombre}</td>
                    <td>
                      {g.comprobante_id ? (
                        <button
                          type="button"
                          className="btn btn-secundario"
                          onClick={() => verComprobante(g.comprobante_id!)}
                        >
                          Ver
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {g.anulado ? (
                        <span className="badge-estado badge-estado--anulada" title={g.motivo_anulacion ?? ''}>
                          Anulado
                        </span>
                      ) : (
                        <span className="badge-estado badge-estado--validada">Vigente</span>
                      )}
                    </td>
                    <td className="tabla__acciones">
                      {!g.anulado && (
                        <button
                          type="button"
                          className="btn btn-anular"
                          onClick={() => setAnulando(g)}
                        >
                          Anular
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {gastos.length === 0 && (
                  <tr>
                    <td colSpan={10}>No hay gastos cargados este mes.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {anulando && (
        <Modal titulo="Anular gasto" onCerrar={() => setAnulando(null)}>
          <div className="form-panel">
            <p>
              {ETIQUETA_CATEGORIA[anulando.categoria] ?? anulando.categoria} ·{' '}
              {formatearPesos(anulando.importe)} · {formatoFecha(anulando.fecha)}
            </p>
            <label>
              Motivo de la anulación
              <input
                value={motivoAnulacion}
                onChange={(e) => setMotivoAnulacion(e.target.value)}
                placeholder="Por qué se anula…"
                autoFocus
              />
            </label>
            {errorAnular && <p className="texto-error">{errorAnular}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setAnulando(null)}>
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
    </section>
  );
}
