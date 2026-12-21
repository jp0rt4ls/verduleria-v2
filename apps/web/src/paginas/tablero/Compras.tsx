import { useEffect, useMemo, useState } from 'react';
import { apiFetch, apiFetchBlob, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { formatoFecha, formatoNumero, formatearPesos } from '../../utilidades/formato';

interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_compra: string;
  unidad_venta: string;
  factor_conversion: string;
  precio_minorista: string;
  precio_bulto: string | null;
  precio_deposito: string | null;
  oferta: string | null;
  cantidad_compra: string;
  precio_unitario: string | null;
  precio_validado: string | null;
  factor_usado: string | null;
  cantidad_descargada: string | null;
}

interface Adjunto {
  id: number;
  nombre: string;
  mime: string;
}

interface Compra {
  id: number;
  fecha: string;
  mercado: string;
  proveedor_id: number;
  proveedor_nombre: string;
  forma_pago: string;
  camionero_id: number;
  camionero_nombre: string;
  estado: string;
  total: string | null;
  flete_total: string | null;
  validada_en: string | null;
  descarga_confirmada_en: string | null;
  anulado: boolean;
  motivo_anulacion: string | null;
  lista_numero_orden: string | null;
  renglones: Renglon[];
  adjuntos: Adjunto[];
}

const ETIQUETA_MERCADO: Record<string, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

const ETIQUETA_ESTADO: Record<string, string> = {
  enviada: 'Por validar',
  validada: 'Validada',
  anulada: 'Anulada',
};

interface FormaRenglon {
  cantidad_compra: string;
  precio_validado: string;
  // R2: precio de venta y promo, editables desde esta misma pantalla al
  // validar — se prellenan con lo que el producto ya tiene cargado.
  precio_minorista: string;
  precio_bulto: string;
  precio_deposito: string;
  oferta: string;
}

// R2: mismo cálculo que hace el servidor al validar (PUT /:id/validar):
// costo por kg = (cantidad × precio validado + flete proporcional) ÷
// (cantidad × factor de conversión). Se recalcula en vivo mientras el Dueño
// edita cantidad/precio/flete, para mostrar el margen antes de guardar.
function costoPorKg(
  cantidadCompra: number,
  precioValidado: number,
  factorConversion: number,
  fleteTotal: number,
  totalBultos: number
): number {
  if (!(cantidadCompra > 0) || !(factorConversion > 0)) return NaN;
  const fleteProporcional = totalBultos > 0 ? (fleteTotal * cantidadCompra) / totalBultos : 0;
  return (cantidadCompra * precioValidado + fleteProporcional) / (cantidadCompra * factorConversion);
}

function margenPorcentaje(precioMinorista: number, costoKg: number): number {
  if (!(costoKg > 0)) return NaN;
  return ((precioMinorista - costoKg) / costoKg) * 100;
}

export default function Compras() {
  const [porValidar, setPorValidar] = useState<Compra[]>([]);
  const [historial, setHistorial] = useState<Compra[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [seleccionada, setSeleccionada] = useState<Compra | null>(null);
  const [form, setForm] = useState<Record<number, FormaRenglon>>({});
  const [fleteTotal, setFleteTotal] = useState('0');
  const [fotoUrl, setFotoUrl] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [errorAccion, setErrorAccion] = useState('');

  const [anulando, setAnulando] = useState<Compra | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState('');
  const [errorAnular, setErrorAnular] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const [pv, todas] = await Promise.all([
        apiFetch<Compra[]>('/api/compras/por-validar'),
        apiFetch<Compra[]>('/api/compras'),
      ]);
      setPorValidar(pv);
      setHistorial(todas.filter((c) => c.estado === 'validada' || c.estado === 'anulada'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las compras');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  useEffect(() => {
    return () => {
      if (fotoUrl) URL.revokeObjectURL(fotoUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function abrirDetalle(compra: Compra) {
    setSeleccionada(compra);
    setErrorAccion('');
    const formInicial: Record<number, FormaRenglon> = {};
    for (const r of compra.renglones) {
      formInicial[r.id] = {
        cantidad_compra: r.cantidad_compra,
        precio_validado: r.precio_validado ?? r.precio_unitario ?? '',
        precio_minorista: r.precio_minorista,
        precio_bulto: r.precio_bulto ?? '',
        precio_deposito: r.precio_deposito ?? '',
        oferta: r.oferta ?? '',
      };
    }
    setForm(formInicial);
    setFleteTotal(compra.flete_total ?? '0');

    if (fotoUrl) {
      URL.revokeObjectURL(fotoUrl);
      setFotoUrl(null);
    }
    const primerAdjunto = compra.adjuntos[0];
    if (primerAdjunto) {
      try {
        const url = await apiFetchBlob(`/api/adjuntos/${primerAdjunto.id}`);
        setFotoUrl(url);
      } catch {
        setFotoUrl(null);
      }
    }
  }

  function cerrarDetalle() {
    setSeleccionada(null);
    if (fotoUrl) {
      URL.revokeObjectURL(fotoUrl);
      setFotoUrl(null);
    }
  }

  const totalValidacion = useMemo(() => {
    if (!seleccionada) return 0;
    return seleccionada.renglones.reduce((acc, r) => {
      const f = form[r.id];
      if (!f) return acc;
      const cant = Number(f.cantidad_compra);
      const precio = Number(f.precio_validado);
      if (!Number.isFinite(cant) || !Number.isFinite(precio)) return acc;
      return acc + cant * precio;
    }, 0);
  }, [seleccionada, form]);

  // R2: bultos totales de la compra tal como está en el formulario ahora
  // mismo (no lo ya guardado) — el mismo denominador que usa el servidor
  // para prorratear el flete, así el costo por kg que se ve en pantalla
  // coincide con el que va a quedar guardado al validar.
  const totalBultosForm = useMemo(() => {
    if (!seleccionada) return 0;
    return seleccionada.renglones.reduce((acc, r) => {
      const cant = Number(form[r.id]?.cantidad_compra);
      return Number.isFinite(cant) ? acc + cant : acc;
    }, 0);
  }, [seleccionada, form]);

  async function validar() {
    if (!seleccionada) return;
    setErrorAccion('');

    const renglones = seleccionada.renglones.map((r) => {
      const f = form[r.id];
      return {
        id: r.id,
        cantidad_compra: Number(f?.cantidad_compra),
        precio_validado: Number(f?.precio_validado),
        precio_minorista: Number(f?.precio_minorista),
        precio_bulto: f?.precio_bulto.trim() ? Number(f.precio_bulto) : null,
        precio_deposito: f?.precio_deposito.trim() ? Number(f.precio_deposito) : null,
        oferta: f?.oferta.trim() ? f.oferta.trim() : null,
      };
    });
    if (renglones.some((r) => !(r.cantidad_compra > 0) || !(r.precio_validado > 0))) {
      setErrorAccion('Cantidad y precio validado tienen que ser mayores a cero en todos los renglones');
      return;
    }
    if (renglones.some((r) => !(r.precio_minorista >= 0))) {
      setErrorAccion('El precio minorista tiene que ser un número mayor o igual a cero en todos los renglones');
      return;
    }

    const flete = Number(fleteTotal);
    if (!Number.isFinite(flete) || flete < 0) {
      setErrorAccion('El flete total tiene que ser un número mayor o igual a cero');
      return;
    }

    setGuardando(true);
    try {
      await apiFetch(`/api/compras/${seleccionada.id}/validar`, {
        method: 'PUT',
        body: JSON.stringify({ renglones, flete_total: flete }),
      });
      cerrarDetalle();
      await cargar();
    } catch (err) {
      setErrorAccion(err instanceof ApiError ? err.message : 'No se pudo validar la compra');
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
    setGuardando(true);
    try {
      await apiFetch(`/api/compras/${anulando.id}/anular`, {
        method: 'POST',
        body: JSON.stringify({ motivo }),
      });
      setAnulando(null);
      setMotivoAnulacion('');
      if (seleccionada?.id === anulando.id) cerrarDetalle();
      await cargar();
    } catch (err) {
      setErrorAnular(err instanceof ApiError ? err.message : 'No se pudo anular la compra');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Compras por validar</h1>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <>
          <div className="compras-lista">
            {porValidar.length === 0 && <p className="compra__sin-datos">No hay compras por validar.</p>}
            {porValidar.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`compras-lista__item${seleccionada?.id === c.id ? ' compras-lista__item--activo' : ''}`}
                onClick={() => abrirDetalle(c)}
              >
                <span className="compras-lista__info">
                  <strong>{c.proveedor_nombre}</strong>
                  <span>
                    {ETIQUETA_MERCADO[c.mercado] ?? c.mercado} · {formatoFecha(c.fecha)} · camionero:{' '}
                    {c.camionero_nombre} · {c.forma_pago === 'cuenta_corriente' ? 'Cuenta corriente' : 'Contado'}
                    {c.lista_numero_orden ? ` · Orden ${c.lista_numero_orden}` : ''}
                  </span>
                </span>
                <span className="badge-estado badge-estado--enviada">
                  {ETIQUETA_ESTADO[c.estado] ?? c.estado}
                </span>
              </button>
            ))}
          </div>

          {seleccionada && (
            <div className="compras-detalle">
              <div className="compras-detalle__renglones">
                <h2>
                  {seleccionada.proveedor_nombre}{' '}
                  <small>
                    ({ETIQUETA_MERCADO[seleccionada.mercado] ?? seleccionada.mercado}
                    {seleccionada.lista_numero_orden ? ` · Orden ${seleccionada.lista_numero_orden}` : ''})
                  </small>
                </h2>
                <div className="tabla-scroll">
                  <table className="tabla-numeros tabla-numeros--compacta">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Cantidad ({seleccionada.renglones[0]?.unidad_compra ?? ''})</th>
                        <th>Precio validado</th>
                        <th>Costo/kg</th>
                        <th>Minorista (x kg)</th>
                        <th>Margen</th>
                        <th>Bulto</th>
                        <th>Depósito</th>
                        <th>Oferta</th>
                        <th>Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seleccionada.renglones.map((r) => {
                        const f = form[r.id] ?? {
                          cantidad_compra: '',
                          precio_validado: '',
                          precio_minorista: '',
                          precio_bulto: '',
                          precio_deposito: '',
                          oferta: '',
                        };
                        const subtotal = Number(f.cantidad_compra) * Number(f.precio_validado);
                        const costoKg = costoPorKg(
                          Number(f.cantidad_compra),
                          Number(f.precio_validado),
                          Number(r.factor_conversion),
                          Number(fleteTotal) || 0,
                          totalBultosForm
                        );
                        const margen = margenPorcentaje(Number(f.precio_minorista), costoKg);
                        return (
                          <tr key={r.id}>
                            <td>
                              {r.producto_nombre}
                              <br />
                              <small>por {r.unidad_compra}</small>
                            </td>
                            <td>
                              <input
                                className="input-celda"
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={f.cantidad_compra}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], cantidad_compra: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="celda-precio">
                              <input
                                className="input-celda"
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={f.precio_validado}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], precio_validado: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="celda-precio">
                              {Number.isFinite(costoKg) ? formatearPesos(costoKg) : '—'}
                            </td>
                            <td className="celda-precio">
                              <input
                                className="input-celda"
                                type="number"
                                step="0.01"
                                min="0"
                                value={f.precio_minorista}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], precio_minorista: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="celda-precio">
                              {Number.isFinite(margen) ? `${formatoNumero(margen)} %` : '—'}
                            </td>
                            <td className="celda-precio">
                              <input
                                className="input-celda"
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="sin cargar"
                                value={f.precio_bulto}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], precio_bulto: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="celda-precio">
                              <input
                                className="input-celda"
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="sin cargar"
                                value={f.precio_deposito}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], precio_deposito: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="input-celda"
                                type="text"
                                placeholder='p. ej. "3*3000"'
                                value={f.oferta}
                                onChange={(e) =>
                                  setForm((actual) => ({
                                    ...actual,
                                    [r.id]: { ...actual[r.id], oferta: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="celda-precio">
                              {Number.isFinite(subtotal) ? formatearPesos(subtotal) : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={9}>Flete total</td>
                        <td className="celda-precio">
                          <input
                            className="input-celda"
                            type="number"
                            step="0.01"
                            min="0"
                            value={fleteTotal}
                            onChange={(e) => setFleteTotal(e.target.value)}
                          />
                        </td>
                      </tr>
                      <tr>
                        <td colSpan={9}>Deuda con el puesto</td>
                        <td className="celda-precio">{formatearPesos(totalValidacion)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {errorAccion && <p className="texto-error">{errorAccion}</p>}

                <div className="compras-detalle__acciones">
                  <button type="button" className="btn btn-principal" onClick={validar} disabled={guardando}>
                    {guardando ? 'Validando…' : 'Validar compra'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-anular"
                    onClick={() => {
                      setAnulando(seleccionada);
                      setMotivoAnulacion('');
                      setErrorAnular('');
                    }}
                    disabled={guardando}
                  >
                    Anular
                  </button>
                  <button type="button" className="btn btn-secundario" onClick={cerrarDetalle}>
                    Cerrar
                  </button>
                </div>
              </div>

              <div className="compras-detalle__foto">
                <h2>Foto del ticket</h2>
                {fotoUrl ? (
                  <img src={fotoUrl} alt="Ticket de la compra" />
                ) : (
                  <p className="compra__sin-datos">Sin foto adjunta.</p>
                )}
              </div>
            </div>
          )}

          <div className="seccion__cabecera">
            <h1>Historial de compras</h1>
          </div>
          <div className="tabla-scroll">
            <table className="tabla-numeros">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Orden</th>
                  <th>Proveedor</th>
                  <th>Mercado</th>
                  <th>Camionero</th>
                  <th>Total</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {historial.map((c) => (
                  <tr key={c.id}>
                    <td>{formatoFecha(c.fecha)}</td>
                    <td>{c.lista_numero_orden ?? '—'}</td>
                    <td>{c.proveedor_nombre}</td>
                    <td>{ETIQUETA_MERCADO[c.mercado] ?? c.mercado}</td>
                    <td>{c.camionero_nombre}</td>
                    <td className="celda-precio">{c.total != null ? formatearPesos(c.total) : '—'}</td>
                    <td>
                      <span className={`badge-estado badge-estado--${c.estado}`}>
                        {ETIQUETA_ESTADO[c.estado] ?? c.estado}
                      </span>
                      {c.estado === 'anulada' && c.motivo_anulacion && (
                        <div>
                          <small>{c.motivo_anulacion}</small>
                        </div>
                      )}
                    </td>
                    <td>
                      {c.estado === 'validada' && (
                        <button
                          type="button"
                          className="btn btn-anular"
                          onClick={() => {
                            setAnulando(c);
                            setMotivoAnulacion('');
                            setErrorAnular('');
                          }}
                        >
                          Anular
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {historial.length === 0 && (
                  <tr>
                    <td colSpan={8}>Todavía no hay compras validadas ni anuladas.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {anulando && (
        <Modal titulo="Anular compra" onCerrar={() => setAnulando(null)}>
          <div className="form-panel">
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
                disabled={guardando}
              >
                {guardando ? 'Anulando…' : 'Confirmar anulación'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
