// Sincronización de la cola offline de Compra del día. Intenta mandar al
// servidor todas las compras `pendiente_envio`: al arrancar la app, cuando
// vuelve la señal (evento `online`) y con el botón "Sincronizar ahora".
// Reintenta con backoff simple mientras queden pendientes y falle.
import { apiFetch, ApiError } from '../api/cliente';
import { actualizarCompraLocal, listarComprasLocales, type CompraLocal } from './db';

interface RespuestaCompra {
  id: number;
}

async function enviarUnaCompra(compra: CompraLocal): Promise<void> {
  const cuerpo = {
    uuid_cliente: compra.uuid_cliente,
    mercado: compra.mercado,
    proveedor_id: compra.proveedor_id,
    forma_pago: compra.forma_pago,
    lista_id: compra.lista_id ?? null,
    observaciones: compra.observaciones ?? null,
    renglones: compra.renglones.map((r) => ({
      producto_id: r.producto_id,
      cantidad_compra: r.cantidad_compra,
      precio_unitario: r.precio_unitario,
      lista_renglon_id: r.lista_renglon_id ?? null,
      observacion: r.observacion ?? null,
    })),
    foto: compra.foto,
  };

  const respuesta = await apiFetch<RespuestaCompra>('/api/compras', {
    method: 'POST',
    body: JSON.stringify(cuerpo),
  });

  await actualizarCompraLocal(compra.uuid_cliente, {
    estado: 'enviada',
    servidor_id: respuesta.id,
    ultimo_error: undefined,
  });
}

export interface ResultadoSync {
  enviadas: number;
  fallidas: number;
}

let sincronizando = false;

export async function sincronizarCompras(): Promise<ResultadoSync> {
  if (sincronizando) return { enviadas: 0, fallidas: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { enviadas: 0, fallidas: 0 };
  }

  sincronizando = true;
  let enviadas = 0;
  let fallidas = 0;
  try {
    const compras = await listarComprasLocales();
    const pendientes = compras.filter((c) => c.estado === 'pendiente_envio');
    for (const compra of pendientes) {
      try {
        await enviarUnaCompra(compra);
        enviadas += 1;
      } catch (err) {
        fallidas += 1;
        await actualizarCompraLocal(compra.uuid_cliente, {
          intentos: (compra.intentos ?? 0) + 1,
          ultimo_error: err instanceof ApiError ? err.message : 'Sin conexión con el servidor',
        });
      }
    }
  } finally {
    sincronizando = false;
  }
  return { enviadas, fallidas };
}

const ESPERA_MIN_MS = 3000;
const ESPERA_MAX_MS = 60000;

/**
 * Arranca la sincronización automática: al llamar, al recuperar señal
 * (`online`) y con backoff mientras sigan quedando pendientes por fallas.
 * `notificar` se llama después de cada intento (haya cambiado algo o no) para
 * que la pantalla refresque contadores y la lista de "Mis compras".
 * Devuelve una función para cortar los listeners/timers al desmontar.
 */
export function iniciarSincronizacionAutomatica(notificar: () => void): () => void {
  let esperaMs = ESPERA_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activo = true;

  async function intentar() {
    if (!activo) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const { fallidas } = await sincronizarCompras();
    if (!activo) return;
    notificar();

    if (fallidas > 0) {
      esperaMs = Math.min(esperaMs * 2, ESPERA_MAX_MS);
      timer = setTimeout(intentar, esperaMs);
    } else {
      esperaMs = ESPERA_MIN_MS;
    }
  }

  function alVolverOnline() {
    esperaMs = ESPERA_MIN_MS;
    intentar();
  }

  window.addEventListener('online', alVolverOnline);
  intentar();

  return () => {
    activo = false;
    window.removeEventListener('online', alVolverOnline);
    if (timer) clearTimeout(timer);
  };
}
