import type { PoolClient } from 'pg';
import { pool } from './db';

// SEC1 · Punto 5: un único punto de entrada para dejar una fila en
// auditoria_accesos, usado desde login, cambio de contraseña y las cuatro
// anulaciones (venta / compra / cierre / pedido). Nunca hace que la
// operación principal falle: si la auditoría no se pudo escribir (base
// caída a mitad de camino, etc.) se loguea el error y se sigue — perder el
// registro de auditoría no puede tirar abajo una venta real.
export interface DatosAuditoria {
  tipo: 'login_ok' | 'login_fail' | 'cambio_password' | 'anulacion' | 'venta_bajo_costo';
  usuario_id?: number | null;
  email?: string | null;
  rol?: string | null;
  ip?: string | null;
  entidad?: string | null;
  entidad_id?: number | null;
  detalle?: string | null;
}

export async function registrarAuditoria(db: PoolClient | typeof pool, datos: DatosAuditoria): Promise<void> {
  try {
    await db.query(
      `insert into auditoria_accesos (tipo, usuario_id, email, rol, ip, entidad, entidad_id, detalle)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        datos.tipo,
        datos.usuario_id ?? null,
        datos.email ?? null,
        datos.rol ?? null,
        datos.ip ?? null,
        datos.entidad ?? null,
        datos.entidad_id ?? null,
        datos.detalle ?? null,
      ]
    );
  } catch (err) {
    console.error('Error registrando auditoría (no bloquea la operación):', err);
  }
}

// Usa el mismo pool "global" — no hace falta pasarlo desde cada ruta que no
// esté ya dentro de una transacción (login, cambio de contraseña).
export function registrarAuditoriaGlobal(datos: DatosAuditoria): void {
  void registrarAuditoria(pool, datos);
}
