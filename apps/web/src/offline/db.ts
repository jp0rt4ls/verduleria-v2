// Cola offline de "Compra del día" (Camionero, S2). Vive en IndexedDB del
// celular con la librería `idb`, así que sobrevive a cerrar la app, quedarse
// sin señal y recargar la página. `sync.ts` es el único que lee esta cola
// para mandarla al servidor; la pantalla de Compra solo lee/escribe acá.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type EstadoLocal = 'borrador' | 'pendiente_envio' | 'enviada';

export interface RenglonLocal {
  producto_id: number;
  producto_nombre: string;
  unidad_compra: string;
  cantidad_compra: number;
  precio_unitario: number | null;
  // R1: si este renglón viene de la checklist de una lista de compra, id del
  // renglón de la lista (listas_compra_renglones) que hay que marcar
  // comprado al enviar. Undefined en los renglones "Compré algo más".
  lista_renglon_id?: number | null;
  observacion?: string | null;
}

export interface FotoLocal {
  nombre: string;
  mime: string;
  datos_base64: string;
}

export interface CompraLocal {
  // Generado con crypto.randomUUID() al crear la compra en el celular. Es la
  // clave local Y lo que el servidor usa para no duplicarla si se reenvía.
  uuid_cliente: string;
  mercado: 'norte' | 'sur' | 'central';
  proveedor_id: number;
  proveedor_nombre: string;
  forma_pago: 'contado' | 'cuenta_corriente';
  renglones: RenglonLocal[];
  foto: FotoLocal | null;
  estado: EstadoLocal;
  camionero_id: number;
  creado_en: string; // ISO — para agrupar "hoy" / "esta semana"
  servidor_id?: number;
  intentos?: number;
  ultimo_error?: string;
  // R1: de qué lista de compra sale (checklist) — null si se cargó libre.
  // numero_orden es solo para mostrar en "Mis compras" sin tener que pedirla.
  lista_id?: number | null;
  numero_orden?: string | null;
  observaciones?: string | null;
}

interface VerduleriaCamioneroDB extends DBSchema {
  compras: {
    key: string;
    value: CompraLocal;
    indexes: { por_estado: string };
  };
}

const NOMBRE_DB = 'verduleria-camionero';
const ALMACEN = 'compras';

let promesaDB: Promise<IDBPDatabase<VerduleriaCamioneroDB>> | null = null;

function abrirDB() {
  if (!promesaDB) {
    promesaDB = openDB<VerduleriaCamioneroDB>(NOMBRE_DB, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(ALMACEN)) {
          const almacen = db.createObjectStore(ALMACEN, { keyPath: 'uuid_cliente' });
          almacen.createIndex('por_estado', 'estado');
        }
      },
    });
  }
  return promesaDB;
}

// Todo lo que toca IndexedDB va envuelto: en un celular viejo, en navegación
// privada o con el almacenamiento lleno, puede tirar. Si eso pasa, la pantalla
// tiene que seguir funcionando (aunque sin cola local).
export async function guardarCompraLocal(compra: CompraLocal): Promise<void> {
  try {
    const db = await abrirDB();
    await db.put(ALMACEN, compra);
  } catch (err) {
    console.error('No se pudo guardar la compra en el celular:', err);
    throw new Error('No se pudo guardar en este celular (¿memoria llena o navegación privada?)');
  }
}

export async function listarComprasLocales(): Promise<CompraLocal[]> {
  try {
    const db = await abrirDB();
    const todas = await db.getAll(ALMACEN);
    return todas.sort((a, b) => b.creado_en.localeCompare(a.creado_en));
  } catch (err) {
    console.error('No se pudieron leer las compras guardadas en este celular:', err);
    return [];
  }
}

export async function actualizarCompraLocal(
  uuid: string,
  cambios: Partial<CompraLocal>
): Promise<void> {
  try {
    const db = await abrirDB();
    const actual = await db.get(ALMACEN, uuid);
    if (!actual) return;
    await db.put(ALMACEN, { ...actual, ...cambios });
  } catch (err) {
    console.error('No se pudo actualizar la compra guardada en este celular:', err);
  }
}

export async function contarPendientes(): Promise<number> {
  const compras = await listarComprasLocales();
  return compras.filter((c) => c.estado === 'pendiente_envio').length;
}
