import { formatoNumero } from '../utilidades/formato';

// F7 · Punto 4: hay stock en negativo en producción (p. ej. TOMATE Cherry,
// ACELGA Bs. As. — ver docs/handoff/F7.md § stock negativo). Nunca se
// oculta: se muestra en rojo con la leyenda "revisar" en Stock, Productos
// y Precios de hoy — cualquier pantalla que muestre una cantidad de stock
// usa este mismo componente para que quede igual en todas.
export function CantidadStock({ cantidad, unidad }: { cantidad: number | string; unidad?: string }) {
  const num = typeof cantidad === 'string' ? Number(cantidad) : cantidad;
  const esNegativo = Number.isFinite(num) && num < 0;
  const texto = `${formatoNumero(cantidad)}${unidad ? ` ${unidad}` : ''}`;
  if (!esNegativo) return <>{texto}</>;
  return (
    <span className="stock-negativo">
      {texto}
      <span className="stock-negativo__revisar">revisar</span>
    </span>
  );
}
