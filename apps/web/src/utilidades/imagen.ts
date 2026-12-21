// Comprimir la foto del ticket en el celular antes de guardarla en la cola
// offline: canvas → JPEG calidad 0.7, lado máximo 1600px. Así una foto de
// varios MB de la cámara queda liviana para viajar por una señal mala.
export interface FotoComprimida {
  nombre: string;
  mime: string;
  datos_base64: string;
}

const LADO_MAXIMO = 1600;
const CALIDAD_JPEG = 0.7;

function escalar(ancho: number, alto: number, ladoMax: number): { ancho: number; alto: number } {
  if (ancho <= ladoMax && alto <= ladoMax) return { ancho, alto };
  const factor = ancho > alto ? ladoMax / ancho : ladoMax / alto;
  return { ancho: Math.round(ancho * factor), alto: Math.round(alto * factor) };
}

async function cargarBitmap(archivo: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(archivo);
  }
  // Fallback para navegadores viejos sin createImageBitmap.
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer la imagen'));
    };
    img.src = url;
  });
}

export async function comprimirFoto(archivo: File): Promise<FotoComprimida> {
  const bitmap = await cargarBitmap(archivo);
  const anchoOriginal = 'width' in bitmap ? bitmap.width : 0;
  const altoOriginal = 'height' in bitmap ? bitmap.height : 0;
  const { ancho, alto } = escalar(anchoOriginal, altoOriginal, LADO_MAXIMO);

  const canvas = document.createElement('canvas');
  canvas.width = ancho;
  canvas.height = alto;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Este celular no puede procesar la foto');
  ctx.drawImage(bitmap, 0, 0, ancho, alto);

  if ('close' in bitmap && typeof bitmap.close === 'function') {
    bitmap.close();
  }

  const dataUrl = canvas.toDataURL('image/jpeg', CALIDAD_JPEG);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const nombreBase = archivo.name.replace(/\.[^./\\]+$/, '') || 'ticket';

  return {
    nombre: `${nombreBase}.jpg`,
    mime: 'image/jpeg',
    datos_base64: base64,
  };
}

export function dataUrlDeFoto(foto: { mime: string; datos_base64: string }): string {
  return `data:${foto.mime};base64,${foto.datos_base64}`;
}

export function bytesDeBase64(base64: string): number {
  // Cada 4 caracteres base64 codifican 3 bytes, menos el padding final.
  const relleno = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - relleno;
}
