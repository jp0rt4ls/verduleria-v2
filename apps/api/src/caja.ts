// Utilidades de Caja Central (S9), compartidas por varias rutas:
// routes/cuentasCorrientes.ts (cobro/pago), routes/gastos.ts (un gasto deja
// también su renglón acá) y routes/caja.ts (retiro del dueño). No es un
// router: solo funciones, igual que storage.ts para los adjuntos.
import type { Pool, PoolClient } from 'pg';
import { pool } from './db';

export interface RegistrarCajaMovimientoInput {
  sucursal_id: number | null;
  tipo: 'ingreso' | 'egreso';
  categoria: string;
  medio?: string | null;
  importe: number;
  referencia_tipo?: string | null;
  referencia_id?: number | null;
  comprobante_adjunto_id?: number | null;
  usuario_id: number;
}

export async function registrarCajaMovimiento(
  input: RegistrarCajaMovimientoInput,
  ejecutor: Pool | PoolClient = pool
): Promise<number> {
  const { rows } = await ejecutor.query<{ id: number }>(
    `insert into caja_movimientos
       (sucursal_id, tipo, categoria, medio, importe, referencia_tipo, referencia_id, comprobante_adjunto_id, usuario_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning id`,
    [
      input.sucursal_id,
      input.tipo,
      input.categoria,
      input.medio ?? null,
      input.importe,
      input.referencia_tipo ?? null,
      input.referencia_id ?? null,
      input.comprobante_adjunto_id ?? null,
      input.usuario_id,
    ]
  );
  return rows[0].id;
}

// El depósito Casa Central (es_central = true) — mismo criterio que
// idDeposito() en routes/pedidosMayoristas.ts y routes/transferencias.ts,
// repetido acá porque este módulo no depende de esos routers.
export async function idCentral(ejecutor: Pool | PoolClient = pool): Promise<number | null> {
  const { rows } = await ejecutor.query<{ id: number }>(
    'select id from sucursales where es_central = true limit 1'
  );
  return rows[0]?.id ?? null;
}
