import { useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { formatoFecha } from '../../utilidades/formato';

interface EventoAuditoria {
  id: number;
  tipo: 'login_ok' | 'login_fail' | 'cambio_password' | 'anulacion';
  usuario_id: number | null;
  email: string | null;
  rol: string | null;
  ip: string | null;
  entidad: string | null;
  entidad_id: number | null;
  detalle: string | null;
  creado_en: string;
}

const TEXTO_TIPO: Record<EventoAuditoria['tipo'], string> = {
  login_ok: 'Ingreso',
  login_fail: 'Ingreso fallido',
  cambio_password: 'Cambio de contraseña',
  anulacion: 'Anulación',
};

const TEXTO_ENTIDAD: Record<string, string> = {
  venta: 'Venta',
  compra: 'Compra',
  pedido: 'Pedido mayorista',
  cierre: 'Cierre observado',
};

function descripcion(e: EventoAuditoria): string {
  if (e.tipo === 'anulacion' && e.entidad) {
    const nombre = TEXTO_ENTIDAD[e.entidad] ?? e.entidad;
    return e.entidad_id ? `${nombre} #${e.entidad_id}` : nombre;
  }
  return e.detalle ?? '';
}

// SEC1 · Punto 5: Tablero → Sistema → Accesos, solo Dueño/Admin. Últimos 30
// días: quién entró (y a quién le falló), quién cambió su contraseña y cada
// anulación (venta / compra / pedido / cierre observado), con usuario, rol,
// IP y fecha-hora — la misma idea de "nada se borra, queda quién y cuándo"
// aplicada a la seguridad, no solo al stock.
export default function Accesos() {
  const [eventos, setEventos] = useState<EventoAuditoria[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<EventoAuditoria[]>('/api/auditoria')
      .then(setEventos)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar la auditoría'))
      .finally(() => setCargando(false));
  }, []);

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Accesos</h1>
      </div>
      <p>Últimos 30 días: ingresos, cambios de contraseña y anulaciones.</p>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <table className="tabla-numeros">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Evento</th>
              <th>Usuario</th>
              <th>Rol</th>
              <th>IP</th>
              <th>Detalle</th>
            </tr>
          </thead>
          <tbody>
            {eventos.map((e) => (
              <tr key={e.id}>
                <td>{formatoFecha(e.creado_en)}</td>
                <td>{TEXTO_TIPO[e.tipo]}</td>
                <td>{e.email ?? '—'}</td>
                <td>{e.rol ?? '—'}</td>
                <td>{e.ip ?? '—'}</td>
                <td>{descripcion(e)}</td>
              </tr>
            ))}
            {eventos.length === 0 && (
              <tr>
                <td colSpan={6}>No hay eventos registrados en los últimos 30 días.</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
