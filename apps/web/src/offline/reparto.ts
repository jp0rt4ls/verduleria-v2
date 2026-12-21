// Cola offline del Repartidor. Vive en IndexedDB (`idb`), así que sobrevive a
// cerrar la app o quedarse sin señal. Arrancó en S5 con "Confirmar carga" de
// transferencias (`cargas`); F4 [#15] agrega acá mismo — mismo `openDB`,
// misma base `verduleria-reparto` — la entrega de pedidos mayoristas
// (`entregas_mayoristas`), en vez de armar una cola paralela nueva: el
// paquete pide explícitamente reusar esta cola, no duplicarla.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { apiFetch, ApiError } from '../api/cliente';

export interface CargaLocal {
  transferencia_id: number;
  creado_en: string;
  intentos?: number;
  ultimo_error?: string;
}

// Mismo formato que FotoLocal de offline/db.ts (Camionero) — se redefine acá
// en vez de importarla para no acoplar la cola del Repartidor a un módulo
// pensado para el Camionero; la forma es la que ya entiende la API (S2/S8).
export interface FotoLocalReparto {
  nombre: string;
  mime: string;
  datos_base64: string;
}

export interface RenglonEntregaLocal {
  id: number;
  cantidad_entregada: number;
}

// F4 [#15]: entrega de un pedido mayorista (S8) encolada offline. Guarda todo
// lo que pide `PUT /api/pedidos-mayoristas/:id/entregar` (renglones, quién
// recibe, firma o foto) más lo mínimo para mostrarla en pantalla sin volver a
// pedir la lista.
export interface EntregaMayoristaLocal {
  pedido_id: number;
  numero: string;
  cliente_nombre: string;
  renglones: RenglonEntregaLocal[];
  recibido_por_nombre: string;
  firma: FotoLocalReparto | null;
  foto: FotoLocalReparto | null;
  creado_en: string;
  intentos?: number;
  ultimo_error?: string;
}

interface VerduleriaRepartoDB extends DBSchema {
  cargas: {
    key: number;
    value: CargaLocal;
  };
  entregas_mayoristas: {
    key: number;
    value: EntregaMayoristaLocal;
  };
}

const NOMBRE_DB = 'verduleria-reparto';
const ALMACEN = 'cargas';
const ALMACEN_ENTREGAS = 'entregas_mayoristas';

let promesaDB: Promise<IDBPDatabase<VerduleriaRepartoDB>> | null = null;

function abrirDB() {
  if (!promesaDB) {
    promesaDB = openDB<VerduleriaRepartoDB>(NOMBRE_DB, 2, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(ALMACEN)) {
          db.createObjectStore(ALMACEN, { keyPath: 'transferencia_id' });
        }
        if (!db.objectStoreNames.contains(ALMACEN_ENTREGAS)) {
          db.createObjectStore(ALMACEN_ENTREGAS, { keyPath: 'pedido_id' });
        }
      },
    });
  }
  return promesaDB;
}

// Como en offline/db.ts: si IndexedDB falla (celular viejo, navegación
// privada, memoria llena), la pantalla tiene que seguir funcionando.
export async function encolarCarga(transferenciaId: number): Promise<void> {
  try {
    const db = await abrirDB();
    await db.put(ALMACEN, { transferencia_id: transferenciaId, creado_en: new Date().toISOString() });
  } catch (err) {
    console.error('No se pudo guardar la carga pendiente en este celular:', err);
  }
}

export async function listarCargasPendientes(): Promise<CargaLocal[]> {
  try {
    const db = await abrirDB();
    return await db.getAll(ALMACEN);
  } catch (err) {
    console.error('No se pudieron leer las cargas pendientes de este celular:', err);
    return [];
  }
}

async function quitarCargaPendiente(id: number): Promise<void> {
  try {
    const db = await abrirDB();
    await db.delete(ALMACEN, id);
  } catch (err) {
    console.error('No se pudo quitar la carga pendiente de este celular:', err);
  }
}

export interface ResultadoSyncReparto {
  enviadas: number;
  fallidas: number;
}

let sincronizando = false;

// Manda cada carga pendiente con PUT /api/transferencias/:id/cargar. El
// servidor devuelve 200 sin duplicar el movimiento de stock si ya estaba
// `en_transito` (reintento tras un corte de señal), así que reintentar acá
// nunca descuenta el stock de Central dos veces.
export async function sincronizarCargas(): Promise<ResultadoSyncReparto> {
  if (sincronizando) return { enviadas: 0, fallidas: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { enviadas: 0, fallidas: 0 };
  }

  sincronizando = true;
  let enviadas = 0;
  let fallidas = 0;
  try {
    const pendientes = await listarCargasPendientes();
    for (const carga of pendientes) {
      try {
        await apiFetch(`/api/transferencias/${carga.transferencia_id}/cargar`, { method: 'PUT' });
        await quitarCargaPendiente(carga.transferencia_id);
        enviadas += 1;
      } catch (err) {
        fallidas += 1;
        console.error('No se pudo confirmar la carga pendiente:', err);
        // No borramos la fila: si fue un 403/404 (entrega de otro repartidor,
        // borrada) queda visible como "no se pudo enviar" en vez de
        // desaparecer en silencio.
        if (err instanceof ApiError) {
          try {
            const db = await abrirDB();
            await db.put(ALMACEN, {
              ...carga,
              intentos: (carga.intentos ?? 0) + 1,
              ultimo_error: err.message,
            });
          } catch {
            // Sin espacio en el celular: no es crítico, se reintenta igual.
          }
        }
      }
    }
  } finally {
    sincronizando = false;
  }
  return { enviadas, fallidas };
}

async function quitarEntregaMayoristaPendiente(pedidoId: number): Promise<void> {
  try {
    const db = await abrirDB();
    await db.delete(ALMACEN_ENTREGAS, pedidoId);
  } catch (err) {
    console.error('No se pudo quitar la entrega mayorista pendiente de este celular:', err);
  }
}

// F4 [#15]: encola "entregar" un pedido mayorista — mismo criterio que
// encolarCarga: si IndexedDB falla, la pantalla tiene que poder seguir
// (el llamador decide qué avisar).
export async function encolarEntregaMayorista(entrega: EntregaMayoristaLocal): Promise<void> {
  try {
    const db = await abrirDB();
    await db.put(ALMACEN_ENTREGAS, entrega);
  } catch (err) {
    console.error('No se pudo guardar la entrega mayorista pendiente en este celular:', err);
    throw new Error('No se pudo guardar en este celular (¿memoria llena o navegación privada?)');
  }
}

export async function listarEntregasMayoristasPendientes(): Promise<EntregaMayoristaLocal[]> {
  try {
    const db = await abrirDB();
    return await db.getAll(ALMACEN_ENTREGAS);
  } catch (err) {
    console.error('No se pudieron leer las entregas mayoristas pendientes de este celular:', err);
    return [];
  }
}

export async function contarPendientesReparto(): Promise<number> {
  const [cargas, entregas] = await Promise.all([
    listarCargasPendientes(),
    listarEntregasMayoristasPendientes(),
  ]);
  return cargas.length + entregas.length;
}

let sincronizandoEntregas = false;

// Manda cada entrega mayorista pendiente con PUT
// /api/pedidos-mayoristas/:id/entregar. A diferencia de "cargar" (S5), este
// endpoint no es idempotente por diseño (la segunda vez que un pedido pasa a
// `entregado` no tiene sentido de negocio) — así que un reintento sobre un
// pedido que en realidad SÍ se guardó la vez anterior (se perdió la
// respuesta, no el envío) devuelve 400 "Este pedido ya fue entregado". Ese
// mensaje puntual se trata como éxito acá (se saca de la cola igual), para no
// dejar una entrega ya hecha reintentando para siempre.
export async function sincronizarEntregasMayoristas(): Promise<ResultadoSyncReparto> {
  if (sincronizandoEntregas) return { enviadas: 0, fallidas: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { enviadas: 0, fallidas: 0 };
  }

  sincronizandoEntregas = true;
  let enviadas = 0;
  let fallidas = 0;
  try {
    const pendientes = await listarEntregasMayoristasPendientes();
    for (const entrega of pendientes) {
      try {
        await apiFetch(`/api/pedidos-mayoristas/${entrega.pedido_id}/entregar`, {
          method: 'PUT',
          body: JSON.stringify({
            renglones: entrega.renglones,
            recibido_por_nombre: entrega.recibido_por_nombre,
            firma: entrega.firma,
            foto: entrega.foto,
          }),
        });
        await quitarEntregaMayoristaPendiente(entrega.pedido_id);
        enviadas += 1;
      } catch (err) {
        if (err instanceof ApiError && /ya fue entregado/i.test(err.message)) {
          await quitarEntregaMayoristaPendiente(entrega.pedido_id);
          enviadas += 1;
          continue;
        }
        fallidas += 1;
        console.error('No se pudo enviar la entrega mayorista pendiente:', err);
        if (err instanceof ApiError) {
          try {
            const db = await abrirDB();
            await db.put(ALMACEN_ENTREGAS, {
              ...entrega,
              intentos: (entrega.intentos ?? 0) + 1,
              ultimo_error: err.message,
            });
          } catch {
            // Sin espacio en el celular: no es crítico, se reintenta igual.
          }
        }
      }
    }
  } finally {
    sincronizandoEntregas = false;
  }
  return { enviadas, fallidas };
}

const ESPERA_MIN_MS = 3000;
const ESPERA_MAX_MS = 60000;

// Mismo patrón de backoff que offline/sync.ts (Camionero): arranca al
// llamar, reintenta al volver la señal, y con backoff mientras sigan
// quedando pendientes por fallas. F4 [#15]: un solo ciclo sincroniza las dos
// colas que viven en esta misma base (cargas de transferencia + entregas
// mayoristas), así queda UNA cola offline de Repartidor, no dos.
export function iniciarSincronizacionAutomaticaReparto(notificar: () => void): () => void {
  let esperaMs = ESPERA_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activo = true;

  async function intentar() {
    if (!activo) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const [rCargas, rEntregas] = await Promise.all([sincronizarCargas(), sincronizarEntregasMayoristas()]);
    if (!activo) return;
    notificar();

    const fallidas = rCargas.fallidas + rEntregas.fallidas;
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
