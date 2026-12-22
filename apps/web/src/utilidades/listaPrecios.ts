// R4: genera la imagen vertical para WhatsApp de la Lista de precios, a
// partir de los mismos productos que se eligen para la versión imprimible
// (ver ListaPrecios.tsx). Se dibuja a mano con canvas — sin agregar ninguna
// librería nueva — porque el navegador ya sabe generar PNG y ya tiene las
// tipografías de marca cargadas (Fredoka/Nunito, ver index.html).

export interface FilaListaPrecios {
  nombre: string;
  factor_conversion: string;
  oferta: string | null;
  precio_minorista: string;
  precio_medio_bulto: string | null;
  precio_bulto: string | null;
  precio_deposito: string | null;
}

const ANCHO = 1080;
const MARGEN = 40;
const ALTO_CABECERA = 250;
const ALTO_ENCABEZADO_TABLA = 56;
const ALTO_FILA = 44;
const ALTO_PIE = 40;

// Ancho de columnas (suman ANCHO - 2*MARGEN = 1000): Producto | Kg | Oferta |
// X Kg | ½ Bulto | Bulto | En Dep. — mismo orden que pide el paquete.
const COLUMNAS = [
  { titulo: 'Producto', ancho: 330, alinear: 'left' as const },
  { titulo: 'Kg', ancho: 70, alinear: 'center' as const },
  { titulo: 'Oferta', ancho: 160, alinear: 'left' as const },
  { titulo: 'X Kg', ancho: 120, alinear: 'right' as const },
  { titulo: '½ Bulto', ancho: 120, alinear: 'right' as const },
  { titulo: 'Bulto', ancho: 110, alinear: 'right' as const },
  { titulo: 'En Dep.', ancho: 90, alinear: 'right' as const },
];

function formatoMoneda(valor: string | null): string {
  if (valor == null) return '—';
  const num = Number(valor);
  if (Number.isNaN(num) || num === 0) return '—';
  return `$${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(num)}`;
}

function truncar(ctx: CanvasRenderingContext2D, texto: string, anchoMax: number): string {
  if (ctx.measureText(texto).width <= anchoMax) return texto;
  let corto = texto;
  while (corto.length > 1 && ctx.measureText(`${corto}…`).width > anchoMax) {
    corto = corto.slice(0, -1);
  }
  return `${corto}…`;
}

// F4 [#5]: convierte bytes crudos a base64 en trozos, para no reventar el
// límite de argumentos de `String.fromCharCode(...bytes)` con una imagen de
// varios cientos de KB (pasarle un array gigante entero tira "Maximum call
// stack size exceeded" en algunos navegadores).
function bytesABase64(bytes: Uint8Array): string {
  let binario = '';
  const TAMANO_TROZO = 0x8000;
  for (let i = 0; i < bytes.length; i += TAMANO_TROZO) {
    binario += String.fromCharCode(...bytes.subarray(i, i + TAMANO_TROZO));
  }
  return btoa(binario);
}

async function cargarLogo(): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = '/logo/logo.svg';
  });
}

function formatoFechaLarga(fechaIso: string): string {
  const [anio, mes, dia] = fechaIso.split('-');
  return `${Number(dia)}/${Number(mes)}/${anio}`;
}

// F4 [#5]: separado de generarImagenListaPrecios para reusar el mismo dibujo
// tanto en la imagen de WhatsApp (PNG) como en el PDF nuevo (que envuelve
// este mismo canvas como JPEG) — un solo lugar que sabe dibujar la lista.
async function construirCanvasListaPrecios(
  filas: FilaListaPrecios[],
  fecha: string
): Promise<HTMLCanvasElement> {
  if (document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // si no carga, se dibuja con la tipografía de reemplazo del sistema
    }
  }

  const alto = ALTO_CABECERA + ALTO_ENCABEZADO_TABLA + filas.length * ALTO_FILA + ALTO_PIE;
  const canvas = document.createElement('canvas');
  canvas.width = ANCHO;
  canvas.height = alto;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Este navegador no puede generar la imagen');

  // Fondo
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, ANCHO, alto);

  // Cabecera: logo + título + fecha
  const logo = await cargarLogo();
  let y = 24;
  if (logo) {
    const altoLogo = 100;
    const anchoLogo = (logo.width / logo.height) * altoLogo;
    ctx.drawImage(logo, (ANCHO - anchoLogo) / 2, y, anchoLogo, altoLogo);
    y += altoLogo + 16;
  } else {
    y += 16;
  }

  ctx.fillStyle = '#0F1E33';
  ctx.textAlign = 'center';
  ctx.font = '700 40px Fredoka, sans-serif';
  ctx.fillText('LISTA DE PRECIOS', ANCHO / 2, y + 32);
  y += 48;
  ctx.font = '600 24px Nunito, sans-serif';
  ctx.fillStyle = '#4A5D78';
  ctx.fillText(formatoFechaLarga(fecha), ANCHO / 2, y + 20);

  // Encabezado de la tabla
  let yTabla = ALTO_CABECERA;
  ctx.fillStyle = '#1D4E89';
  ctx.fillRect(MARGEN, yTabla, ANCHO - 2 * MARGEN, ALTO_ENCABEZADO_TABLA);
  ctx.font = '700 24px Fredoka, sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  let x = MARGEN;
  for (const col of COLUMNAS) {
    ctx.textAlign = col.alinear;
    const tx = col.alinear === 'left' ? x + 14 : col.alinear === 'right' ? x + col.ancho - 14 : x + col.ancho / 2;
    ctx.fillText(col.titulo, tx, yTabla + ALTO_ENCABEZADO_TABLA / 2);
    x += col.ancho;
  }
  yTabla += ALTO_ENCABEZADO_TABLA;

  // Filas
  ctx.font = '600 22px Nunito, sans-serif';
  filas.forEach((f, i) => {
    const yFila = yTabla + i * ALTO_FILA;
    ctx.fillStyle = i % 2 === 0 ? '#FFFFFF' : '#F1F5FB';
    ctx.fillRect(MARGEN, yFila, ANCHO - 2 * MARGEN, ALTO_FILA);

    const valores = [
      f.nombre,
      new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(Number(f.factor_conversion)),
      f.oferta && f.oferta.trim() !== '' ? f.oferta : '—',
      formatoMoneda(f.precio_minorista),
      formatoMoneda(f.precio_medio_bulto),
      formatoMoneda(f.precio_bulto),
      formatoMoneda(f.precio_deposito),
    ];

    ctx.fillStyle = '#0F1E33';
    let xCol = MARGEN;
    valores.forEach((valor, ic) => {
      const col = COLUMNAS[ic];
      ctx.textAlign = col.alinear;
      const tx = col.alinear === 'left' ? xCol + 14 : col.alinear === 'right' ? xCol + col.ancho - 14 : xCol + col.ancho / 2;
      const anchoDisponible = col.ancho - 20;
      const texto = truncar(ctx, valor, anchoDisponible);
      ctx.fillText(texto, tx, yFila + ALTO_FILA / 2);
      xCol += col.ancho;
    });

    ctx.strokeStyle = '#D3DEEC';
    ctx.beginPath();
    ctx.moveTo(MARGEN, yFila + ALTO_FILA);
    ctx.lineTo(ANCHO - MARGEN, yFila + ALTO_FILA);
    ctx.stroke();
  });

  // Pie
  ctx.textAlign = 'center';
  ctx.font = '600 18px Nunito, sans-serif';
  ctx.fillStyle = '#7E8EA6';
  ctx.fillText('Verdulería Ejemplo — frutas y verduras', ANCHO / 2, yTabla + filas.length * ALTO_FILA + ALTO_PIE / 2 + 4);

  return canvas;
}

export async function generarImagenListaPrecios(
  filas: FilaListaPrecios[],
  fecha: string
): Promise<Blob> {
  const canvas = await construirCanvasListaPrecios(filas, fecha);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo generar la imagen'));
    }, 'image/png');
  });
}

// F4 [#5]: arma un PDF de una sola página envolviendo el mismo canvas (como
// JPEG) — a mano, sin agregar ninguna librería de generación de PDF (mismo
// criterio que R4 tomó para no sumar dependencias: ver docs/handoff/R4.md
// "Decisiones"). 1px de canvas = 0.75pt (96dpi → 72dpi), así el tamaño de
// página queda proporcional al contenido en vez de forzar A4 con una lista
// que puede tener pocas o cientos de filas.
export async function generarPdfListaPrecios(filas: FilaListaPrecios[], fecha: string): Promise<Blob> {
  const canvas = await construirCanvasListaPrecios(filas, fecha);
  const jpegBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo generar el PDF'));
    }, 'image/jpeg', 0.92);
  });
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());

  const anchoPt = Math.round(canvas.width * 0.75);
  const altoPt = Math.round(canvas.height * 0.75);

  const codificador = new TextEncoder();
  const partes: Uint8Array[] = [];
  const offsets: number[] = [];
  let offset = 0;

  function texto(s: string) {
    const bytes = codificador.encode(s);
    partes.push(bytes);
    offset += bytes.length;
  }
  function binario(bytes: Uint8Array) {
    partes.push(bytes);
    offset += bytes.length;
  }
  function marcar(n: number) {
    offsets[n] = offset;
  }

  texto('%PDF-1.4\n');

  marcar(1);
  texto('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  marcar(2);
  texto('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  marcar(3);
  texto(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${anchoPt} ${altoPt}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
  );

  marcar(4);
  texto(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  binario(jpegBytes);
  texto('\nendstream\nendobj\n');

  const contenido = `q\n${anchoPt} 0 0 ${altoPt} 0 0 cm\n/Im0 Do\nQ`;
  const contenidoBytes = codificador.encode(contenido);
  marcar(5);
  texto(`5 0 obj\n<< /Length ${contenidoBytes.length} >>\nstream\n`);
  binario(contenidoBytes);
  texto('\nendstream\nendobj\n');

  const xrefOffset = offset;
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  texto(xref);
  texto(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  return new Blob(partes as BlobPart[], { type: 'application/pdf' });
}

export interface ArchivoBase64 {
  mime: string;
  datos_base64: string;
}

// F4 [#5]: junta imagen (PNG) + PDF en base64, listos para el POST que los
// guarda en el historial (GET/POST /api/listas-precios).
export async function generarArchivosListaPrecios(
  filas: FilaListaPrecios[],
  fecha: string
): Promise<{ imagen: ArchivoBase64; pdf: ArchivoBase64 }> {
  const [imagenBlob, pdfBlob] = await Promise.all([
    generarImagenListaPrecios(filas, fecha),
    generarPdfListaPrecios(filas, fecha),
  ]);
  const [imagenBytes, pdfBytes] = await Promise.all([
    imagenBlob.arrayBuffer().then((b) => new Uint8Array(b)),
    pdfBlob.arrayBuffer().then((b) => new Uint8Array(b)),
  ]);
  return {
    imagen: { mime: 'image/png', datos_base64: bytesABase64(imagenBytes) },
    pdf: { mime: 'application/pdf', datos_base64: bytesABase64(pdfBytes) },
  };
}

export function descargarBlob(blob: Blob, nombreArchivo: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
