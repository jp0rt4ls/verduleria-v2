// Buscador de productos usado por el camionero (S2) y por "Se tira" (S4):
// sin texto, muestra los más usados primero (ingreso_semanal_bultos, la
// base de productos); con texto, filtra por nombre. Tiene que rendir con
// 247+ productos.
const MAS_USADOS = 12;
const LIMITE_BUSQUEDA = 30;

interface ProductoBuscable {
  nombre: string;
  ingreso_semanal_bultos?: string | number | null;
}

export function productosParaBuscador<T extends ProductoBuscable>(productos: T[], busqueda: string): T[] {
  const texto = busqueda.trim().toLowerCase();
  if (!texto) {
    return [...productos]
      .sort((a, b) => Number(b.ingreso_semanal_bultos ?? 0) - Number(a.ingreso_semanal_bultos ?? 0))
      .slice(0, MAS_USADOS);
  }
  return productos.filter((p) => p.nombre.toLowerCase().includes(texto)).slice(0, LIMITE_BUSQUEDA);
}
