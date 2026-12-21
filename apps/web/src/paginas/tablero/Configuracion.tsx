import { type FormEvent, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatearPesos } from '../../utilidades/formato';

// C2 · Primera pantalla de "Configuración" del sistema (docs/handoff/C1.md
// ya había dejado la tabla `configuracion` y el `GET/PUT /api/configuracion`
// listos, sin pantalla propia todavía). Dos usos, ambos sobre la misma tabla
// clave/valor: el umbral de diferencia de caja que ya usaba `/caja` (C1) y el
// token de solo lectura de `/tv` (C2) — no hace falta una pantalla por
// clave, es la misma lista.
export default function Configuracion() {
  const [valores, setValores] = useState<Record<string, string>>({});
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [umbral, setUmbral] = useState('5000');
  const [guardandoUmbral, setGuardandoUmbral] = useState(false);
  const [mensajeUmbral, setMensajeUmbral] = useState('');

  // F3 [#27]: umbral de antigüedad (días) de la alerta "cobro vencido" del
  // Tablero General (S11) — mismo patrón que el umbral de diferencia de caja.
  const [umbralDias, setUmbralDias] = useState('7');
  const [guardandoUmbralDias, setGuardandoUmbralDias] = useState(false);
  const [mensajeUmbralDias, setMensajeUmbralDias] = useState('');

  const [guardandoToken, setGuardandoToken] = useState(false);
  const [mensajeToken, setMensajeToken] = useState('');
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    cargar();
  }, []);

  function cargar() {
    setCargando(true);
    apiFetch<Record<string, string>>('/api/configuracion')
      .then((data) => {
        setValores(data);
        if (data.umbral_diferencia_caja) setUmbral(data.umbral_diferencia_caja);
        if (data.umbral_dias_antiguedad) setUmbralDias(data.umbral_dias_antiguedad);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar la configuración'))
      .finally(() => setCargando(false));
  }

  async function guardarClave(clave: string, valor: string) {
    return apiFetch(`/api/configuracion/${clave}`, {
      method: 'PUT',
      body: JSON.stringify({ valor }),
    });
  }

  async function guardarUmbral(e: FormEvent) {
    e.preventDefault();
    const numero = Number(umbral);
    if (!Number.isFinite(numero) || numero < 0) {
      setMensajeUmbral('El umbral tiene que ser un número mayor o igual a 0');
      return;
    }
    setGuardandoUmbral(true);
    setMensajeUmbral('');
    try {
      await guardarClave('umbral_diferencia_caja', String(numero));
      setValores((v) => ({ ...v, umbral_diferencia_caja: String(numero) }));
      setMensajeUmbral('Guardado.');
    } catch (err) {
      setMensajeUmbral(err instanceof ApiError ? err.message : 'No se pudo guardar');
    } finally {
      setGuardandoUmbral(false);
    }
  }

  async function guardarUmbralDias(e: FormEvent) {
    e.preventDefault();
    const numero = Number(umbralDias);
    if (!Number.isInteger(numero) || numero < 0) {
      setMensajeUmbralDias('El umbral tiene que ser un número entero de días, mayor o igual a 0');
      return;
    }
    setGuardandoUmbralDias(true);
    setMensajeUmbralDias('');
    try {
      await guardarClave('umbral_dias_antiguedad', String(numero));
      setValores((v) => ({ ...v, umbral_dias_antiguedad: String(numero) }));
      setMensajeUmbralDias('Guardado.');
    } catch (err) {
      setMensajeUmbralDias(err instanceof ApiError ? err.message : 'No se pudo guardar');
    } finally {
      setGuardandoUmbralDias(false);
    }
  }

  async function generarTokenTv() {
    setGuardandoToken(true);
    setMensajeToken('');
    setCopiado(false);
    try {
      const nuevoToken = crypto.randomUUID();
      await guardarClave('tv_token', nuevoToken);
      setValores((v) => ({ ...v, tv_token: nuevoToken }));
      setMensajeToken('Token nuevo generado. El enlace anterior dejó de funcionar.');
    } catch (err) {
      setMensajeToken(err instanceof ApiError ? err.message : 'No se pudo generar el token');
    } finally {
      setGuardandoToken(false);
    }
  }

  async function copiarEnlace() {
    if (!enlaceTv) return;
    try {
      await navigator.clipboard.writeText(enlaceTv);
      setCopiado(true);
    } catch {
      // Sin permiso de portapapeles: el enlace ya queda visible en el campo
      // de solo lectura para copiarlo a mano.
    }
  }

  const tvToken = valores.tv_token ?? null;
  const enlaceTv = tvToken ? `${window.location.origin}/tv?token=${tvToken}` : null;

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Configuración</h1>
      </div>

      {error && <p className="texto-error">{error}</p>}
      {cargando && <p style={{ color: 'var(--dtinta)' }}>Cargando…</p>}

      {!cargando && !error && (
        <>
          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <h2 style={{ color: 'var(--dtinta)' }}>Umbral de diferencia de caja</h2>
            <p style={{ color: 'var(--dtinta2)' }}>
              A partir de qué diferencia (en pesos) una rendición aparece como crítica en Caja general y en el
              Tablero TV. Hoy: {formatearPesos(Number(valores.umbral_diferencia_caja ?? 5000))}.
            </p>
            <form className="form-panel" onSubmit={guardarUmbral} style={{ maxWidth: 320 }}>
              <label>
                Umbral ($)
                <input
                  className="input-oscuro"
                  type="number"
                  min="0"
                  step="1"
                  value={umbral}
                  onChange={(e) => setUmbral(e.target.value)}
                />
              </label>
              <div className="form-panel__acciones">
                <button type="submit" className="btn btn-principal" disabled={guardandoUmbral}>
                  {guardandoUmbral ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
              {mensajeUmbral && <p style={{ color: 'var(--dtinta2)' }}>{mensajeUmbral}</p>}
            </form>
          </div>

          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <h2 style={{ color: 'var(--dtinta)' }}>Umbral de antigüedad para cobros vencidos</h2>
            <p style={{ color: 'var(--dtinta2)' }}>
              A partir de cuántos días de atraso una institución dispara la alerta "cobro vencido" en el Tablero →
              General. Hoy: {valores.umbral_dias_antiguedad ?? 7} día(s).
            </p>
            <form className="form-panel" onSubmit={guardarUmbralDias} style={{ maxWidth: 320 }}>
              <label>
                Umbral (días)
                <input
                  className="input-oscuro"
                  type="number"
                  min="0"
                  step="1"
                  value={umbralDias}
                  onChange={(e) => setUmbralDias(e.target.value)}
                />
              </label>
              <div className="form-panel__acciones">
                <button type="submit" className="btn btn-principal" disabled={guardandoUmbralDias}>
                  {guardandoUmbralDias ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
              {mensajeUmbralDias && <p style={{ color: 'var(--dtinta2)' }}>{mensajeUmbralDias}</p>}
            </form>
          </div>

          <div className="panel-seccion" style={{ background: 'var(--dpanel)', borderLeftColor: 'var(--verde-hoja)' }}>
            <h2 style={{ color: 'var(--dtinta)' }}>Tablero TV — enlace de solo lectura</h2>
            <p style={{ color: 'var(--dtinta2)' }}>
              Enlace para dejar abierto en el televisor de la sala administrativa, sin necesidad de iniciar sesión.
              Generar un token nuevo invalida el enlace anterior al instante.
            </p>
            {enlaceTv ? (
              <div className="form-panel" style={{ maxWidth: 560 }}>
                <label>
                  Enlace actual
                  <input className="input-oscuro" type="text" readOnly value={enlaceTv} onFocus={(e) => e.currentTarget.select()} />
                </label>
                <div className="form-panel__acciones">
                  <button type="button" className="btn btn-secundario" onClick={copiarEnlace}>
                    {copiado ? 'Copiado ✓' : 'Copiar enlace'}
                  </button>
                  <button type="button" className="btn btn-principal" onClick={generarTokenTv} disabled={guardandoToken}>
                    {guardandoToken ? 'Generando…' : 'Generar token nuevo'}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn btn-principal" onClick={generarTokenTv} disabled={guardandoToken}>
                {guardandoToken ? 'Generando…' : 'Generar el enlace de /tv'}
              </button>
            )}
            {mensajeToken && <p style={{ color: 'var(--dtinta2)' }}>{mensajeToken}</p>}
          </div>
        </>
      )}
    </section>
  );
}
