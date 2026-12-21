// Exportación a Excel del Tablero del dueño (S11). No se suma una librería
// nueva (regla del proyecto, "no agregues librerías de UI"; acá tampoco hace
// falta una de datos): se genera un CSV con BOM UTF-8 y separador ";" —el
// que Excel en configuración regional Argentina espera por defecto—, que
// Excel abre directo (doble clic) con acentos, "$" y decimales con coma bien
// mostrados. Mismo criterio "sin librería" que ya usa R4 para el PDF/imagen
// de la lista de precios (window.print + <canvas>).
export function exportarCSV(
  nombreArchivo: string,
  columnas: string[],
  filas: (string | number | null | undefined)[][]
): void {
  const escapar = (valor: string | number | null | undefined): string => {
    const texto = valor == null ? '' : String(valor);
    if (/[;"\n]/.test(texto)) {
      return `"${texto.replace(/"/g, '""')}"`;
    }
    return texto;
  };
  const lineas = [
    columnas.map(escapar).join(';'),
    ...filas.map((fila) => fila.map(escapar).join(';')),
  ];
  const contenido = '﻿' + lineas.join('\r\n');
  const blob = new Blob([contenido], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo.endsWith('.csv') ? nombreArchivo : `${nombreArchivo}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
