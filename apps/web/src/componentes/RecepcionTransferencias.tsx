import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../api/cliente';
import { formatoNumero } from '../utilidades/formato';

// Recepción de transferencias renglón por renglón (S5), compartido entre
// Encargada (/sucursal) y Repartidor (/reparto — cuando le toca a él cerrar
// la entrega). GET /api/transferencias?estado=en_transito ya devuelve, según
// el rol de quien pregunta, solo lo que corresponde (la Encargada: las de su
// sucursal; el Repartidor: las suyas), así que este componente no filtra
// nada más. Online únicamente: a diferencia de "confirmar carga" (S5, ver
// offline/reparto.ts), el paquete no pide que esta acción funcione sin señal
// — ver docs/handoff/S5.md.
interface Renglon {
  id: number;
  producto_id: number;
  producto_nombre: string;
  unidad_venta: string;
  cantidad_enviada: string;
}

interface Transferencia {
  id: number;
  pedido_numero: string | null;
  destino_nombre: string;
  renglones: Renglon[];
}

export function RecepcionTransferencias({ colorBorde }: { colorBorde: string }) {
  const [transferencias, setTransferencias] = useState<Transferencia[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [valores, setValores] = useState<Record<number, Record<number, string>>>({});
  const [guardandoId, setGuardandoId] = useState<number | null>(null);
  const [errorGuardado, setErrorGuardado] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Transferencia[]>('/api/transferencias?estado=en_transito');
      setTransferencias(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar las transferencias');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  async function confirmarRecepcion(t: Transferencia) {
    setErrorGuardado('');
    const renglones = t.renglones.map((r) => ({
      id: r.id,
      cantidad_recibida: Number(valores[t.id]?.[r.id] ?? r.cantidad_enviada),
    }));
    if (renglones.some((r) => !Number.isFinite(r.cantidad_recibida) || r.cantidad_recibida < 0)) {
      setErrorGuardado('La cantidad recibida no puede ser negativa');
      return;
    }
    setGuardandoId(t.id);
    try {
      await apiFetch(`/api/transferencias/${t.id}/recibir`, {
        method: 'PUT',
        body: JSON.stringify({ renglones }),
      });
      await cargar();
    } catch (err) {
      setErrorGuardado(
        err instanceof ApiError ? err.message : 'No se pudo confirmar la recepción'
      );
    } finally {
      setGuardandoId(null);
    }
  }

  return (
    <div className="panel-seccion" style={{ borderLeftColor: colorBorde }}>
      <h2>Transferencias por recibir</h2>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}
      {!cargando && !error && transferencias.length === 0 && (
        <p className="compra__sin-datos">No hay transferencias en camino.</p>
      )}

      {!cargando &&
        !error &&
        transferencias.map((t) => (
          <div key={t.id} style={{ marginBottom: 20 }}>
            <p>
              <strong>{t.pedido_numero ?? 'Transferencia directa'}</strong> — {t.destino_nombre}
            </p>
            {t.renglones.map((r) => {
              const valor = valores[t.id]?.[r.id] ?? r.cantidad_enviada;
              const difiere = Number(valor) !== Number(r.cantidad_enviada);
              return (
                <div key={r.id} className="descarga__renglon">
                  <div className="descarga__renglon-info">
                    <strong>{r.producto_nombre}</strong>
                    <span>
                      Enviado: {formatoNumero(r.cantidad_enviada)} {r.unidad_venta}
                    </span>
                    {difiere && (
                      <span className="diferencia-aviso">
                        Diferencia: {formatoNumero(Number(valor) - Number(r.cantidad_enviada))}{' '}
                        {r.unidad_venta}
                      </span>
                    )}
                  </div>
                  <input
                    className="descarga__input"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={valor}
                    onChange={(e) =>
                      setValores((actual) => ({
                        ...actual,
                        [t.id]: { ...actual[t.id], [r.id]: e.target.value },
                      }))
                    }
                  />
                </div>
              );
            })}
            <button
              type="button"
              className="btn btn-principal btn-xl"
              onClick={() => confirmarRecepcion(t)}
              disabled={guardandoId === t.id}
              style={{ marginTop: 12 }}
            >
              {guardandoId === t.id ? 'Confirmando…' : 'Confirmar recepción'}
            </button>
          </div>
        ))}

      {errorGuardado && <p className="texto-error">{errorGuardado}</p>}
    </div>
  );
}
