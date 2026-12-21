// Cliente HTTP mínimo para hablar con la API desde las pantallas de ABM
// (S1 en adelante). Manda el JWT guardado por AuthContext y traduce
// respuestas de error `{ error: string }` en excepciones legibles.
import { CLAVE_TOKEN } from '../auth/AuthContext';

export class ApiError extends Error {}

export async function apiFetch<T>(ruta: string, opciones: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(CLAVE_TOKEN);

  const res = await fetch(ruta, {
    ...opciones,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opciones.headers ?? {}),
    },
  });

  if (!res.ok) {
    let mensaje = 'Error de conexión con el servidor';
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) mensaje = data.error;
    } catch {
      // sin cuerpo JSON en la respuesta de error
    }
    throw new ApiError(mensaje);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

// Para binarios servidos detrás del JWT (S3: foto del ticket de una compra
// en la pantalla de validación). Un <img src="..."> no puede mandar el
// header Authorization, así que se pide como blob y se arma un object URL.
// Quien la use es responsable de revocarlo (URL.revokeObjectURL) al
// desmontar o reemplazar la imagen.
export async function apiFetchBlob(ruta: string): Promise<string> {
  const token = localStorage.getItem(CLAVE_TOKEN);
  const res = await fetch(ruta, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    throw new ApiError('No se pudo cargar la imagen');
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
