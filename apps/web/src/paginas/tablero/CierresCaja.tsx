import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha, formatearPesos } from '../../utilidades/formato';

interface Cierre {
  id: number;
  sucursal_nombre: string;
  nivel: 'vendedora' | 'encargada' | 'cajero';
  fecha: string;
  usuario_nombre: string;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  confirmado_por_nombre: string | null;
  observaciones: string | null;
  creado_en: string;
}

interface ResumenCentral {
  sucursales_sin_cerrar: string[];
  cierre_central: { id: number } | null;
}

const ETIQUETA_NIVEL: Record<Cierre['nivel'], string> = {
  vendedora: 'Vendedora',
  encargada: 'Sucursal (Encargada)',
  cajero: 'Central (Cajero)',
};

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function CierresCaja() {
  const [fecha, setFecha] = useState(hoyISO());

  const [cierres, setCierres] = useState<Cierre[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [resumenCentral, setResumenCentral] = useState<ResumenCentral | null>(null);

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const [lista, central] = await Promise.all([
        apiFetch<Cierre[]>(`/api/cierres-caja?fecha=${fecha}`),
        apiFetch<ResumenCentral>(`/api/cierres-caja/resumen-central?fecha=${fecha}`),
      ]);
      setCierres(lista);
      setResumenCentral(central);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los cierres de caja');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fecha]);

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Cierres de caja</h1>
        <input
          className="input-oscuro"
          type="date"
          value={fecha}
          onChange={(e) => setFecha(e.target.value)}
        />
      </div>

      {error && <p className="texto-error">{error}</p>}

      {!cargando && resumenCentral && (
        <div
          className="panel-seccion"
          style={{
            background: 'var(--dpanel)',
            borderLeftColor:
              resumenCentral.sucursales_sin_cerrar.length > 0 ? 'var(--critico)' : 'var(--ok)',
          }}
        >
          <h2 style={{ color: 'var(--dtinta)' }}>Alertas del día</h2>
          {resumenCentral.sucursales_sin_cerrar.length > 0 ? (
            <p style={{ color: 'var(--dtinta)' }}>
              Todavía no cerraron: {resumenCentral.sucursales_sin_cerrar.join(', ')}.
            </p>
          ) : (
            <p style={{ color: 'var(--dtinta)' }}>Todas las sucursales cerraron hoy.</p>
          )}
          <p style={{ color: 'var(--dtinta)' }}>
            {resumenCentral.cierre_central ? 'Central ya cerró el consolidado.' : 'Central todavía no cerró el consolidado.'}
          </p>
        </div>
      )}

      <div className="tabla-scroll" style={{ marginTop: 16 }}>
        <table className="tabla-numeros">
          <thead>
            <tr>
              <th>Sucursal</th>
              <th>Nivel</th>
              <th>Quién cerró</th>
              <th>Esperado (efectivo)</th>
              <th>Contado</th>
              <th>Diferencia</th>
              <th>Confirmado por</th>
              <th>Hora</th>
            </tr>
          </thead>
          <tbody>
            {cierres.map((c) => (
              <tr key={c.id}>
                <td>{c.sucursal_nombre}</td>
                <td>{ETIQUETA_NIVEL[c.nivel]}</td>
                <td>{c.usuario_nombre}</td>
                <td className="celda-precio">{formatearPesos(c.esperado_efectivo)}</td>
                <td className="celda-precio">{formatearPesos(c.contado_efectivo)}</td>
                <td
                  className="celda-precio"
                  style={{ color: Number(c.diferencia) === 0 ? 'var(--ok)' : 'var(--critico)', fontWeight: 700 }}
                >
                  {formatearPesos(c.diferencia)}
                </td>
                <td>{c.confirmado_por_nombre ?? '—'}</td>
                <td>{formatoFecha(c.creado_en)}</td>
              </tr>
            ))}
            {!cargando && cierres.length === 0 && (
              <tr>
                <td colSpan={8}>No hay cierres de caja ese día.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
