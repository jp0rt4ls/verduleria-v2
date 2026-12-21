import type { NextFunction, Request, Response } from 'express';

// SEC1 · Punto 2: freno de fuerza bruta sobre POST /api/auth/login, en
// memoria (sin librería nueva). Dos capas independientes:
//  - Por IP: como mucho 10 intentos cada 15 minutos, sea cual sea el email.
//  - Por email: 5 fallos SEGUIDOS bloquean ESE email 15 minutos (un login
//    correcto en el medio resetea el contador — no es "5 fallos históricos").
//
// Limitación conocida y aceptada (Vercel serverless, ver docs/seguridad.md):
// esto vive en la memoria del proceso. Con más de una instancia corriendo en
// paralelo (autoscaling), cada una cuenta por separado — el límite real
// termina siendo "N intentos por instancia", no global. Para el tamaño de
// este negocio (una sola sucursal Central + 3 locales, un puñado de
// usuarios) es una mejora real sobre no tener nada, y evita sumar Redis u
// otra dependencia externa solo para esto. Si el despliegue real termina con
// varias instancias concurrentes, ver "Decisiones que el dueño tiene que
// revisar" en docs/handoff/SEC1.md.

const VENTANA_IP_MS = 15 * 60 * 1000;
const MAX_INTENTOS_IP = 10;
const MAX_FALLOS_EMAIL = 5;
const BLOQUEO_EMAIL_MS = 15 * 60 * 1000;

interface ContadorIP {
  intentos: number;
  desde: number;
}
interface ContadorEmail {
  fallos: number;
  bloqueadoHasta: number | null;
}

const porIP = new Map<string, ContadorIP>();
const porEmail = new Map<string, ContadorEmail>();

// Limpieza perezosa: cada llamada de más de VENTANA_IP_MS de antigüedad se
// descarta al pasar por acá, así el mapa no crece sin límite en un proceso
// que queda corriendo días (tsx watch / servidor propio).
function limpiarVencidos() {
  const ahora = Date.now();
  for (const [ip, c] of porIP) {
    if (ahora - c.desde > VENTANA_IP_MS) porIP.delete(ip);
  }
  for (const [email, c] of porEmail) {
    if (c.bloqueadoHasta !== null && ahora > c.bloqueadoHasta) porEmail.delete(email);
  }
}

function ipDe(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'desconocida';
}

/** Middleware: corre ANTES de intentar el login, corta con 429 si corresponde. */
export function frenoLogin(req: Request, res: Response, next: NextFunction) {
  limpiarVencidos();
  const ahora = Date.now();
  const ip = ipDe(req);
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

  const contadorIP = porIP.get(ip);
  if (contadorIP && ahora - contadorIP.desde <= VENTANA_IP_MS && contadorIP.intentos >= MAX_INTENTOS_IP) {
    return res.status(429).json({ error: 'Demasiados intentos desde esta conexión. Probá de nuevo en unos minutos.' });
  }

  if (email) {
    const contadorEmail = porEmail.get(email);
    if (contadorEmail?.bloqueadoHasta && ahora < contadorEmail.bloqueadoHasta) {
      return res.status(429).json({ error: 'Demasiados intentos fallidos con ese email. Probá de nuevo en unos minutos.' });
    }
  }

  next();
}

/** Se llama después de resolver el login (haya salido bien o mal). */
export function registrarIntentoLogin(req: Request, exito: boolean) {
  const ahora = Date.now();
  const ip = ipDe(req);
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

  const contadorIP = porIP.get(ip);
  if (!contadorIP || ahora - contadorIP.desde > VENTANA_IP_MS) {
    porIP.set(ip, { intentos: 1, desde: ahora });
  } else {
    contadorIP.intentos += 1;
  }

  if (!email) return;
  if (exito) {
    porEmail.delete(email);
    return;
  }
  const contadorEmail = porEmail.get(email) ?? { fallos: 0, bloqueadoHasta: null };
  contadorEmail.fallos += 1;
  if (contadorEmail.fallos >= MAX_FALLOS_EMAIL) {
    contadorEmail.bloqueadoHasta = ahora + BLOQUEO_EMAIL_MS;
  }
  porEmail.set(email, contadorEmail);
}
