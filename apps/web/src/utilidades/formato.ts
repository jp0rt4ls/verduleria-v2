// Formateo de pesos y fechas en español rioplatense para las tablas de ABM.

export function formatearPesos(valor: number | string): string {
  const num = typeof valor === 'string' ? Number(valor) : valor;
  if (Number.isNaN(num)) return '$ 0';
  return `$ ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(num)}`;
}

export function formatoNumero(valor: number | string): string {
  const num = typeof valor === 'string' ? Number(valor) : valor;
  if (Number.isNaN(num)) return '0';
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(num);
}

export function formatoFecha(fechaIso: string): string {
  return new Date(fechaIso).toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// R1: "21/9" sin ceros a la izquierda, para la cabecera de una lista de
// compra ("Orden OC-2026-0001 · 21/9 · Norte..."). `fecha` es una columna
// `date` de Postgres (YYYY-MM-DD, sin hora) — se parsea a mano para no
// arrastrar corrimientos de huso horario de `new Date('YYYY-MM-DD')`.
export function formatoFechaCorta(fecha: string): string {
  const [, mes, dia] = fecha.slice(0, 10).split('-');
  return `${Number(dia)}/${Number(mes)}`;
}
