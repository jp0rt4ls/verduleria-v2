import './env';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { MODO_DEMO } from './db';
import adjuntosRouter from './routes/adjuntos';
import auditoriaRouter from './routes/auditoria';
import authRouter from './routes/auth';
import cajaRouter from './routes/caja';
import cierresCajaRouter from './routes/cierresCaja';
import clientesRouter from './routes/clientes';
import comprasRouter from './routes/compras';
import configuracionRouter from './routes/configuracion';
import conteosRouter from './routes/conteos';
import cuentasCorrientesRouter from './routes/cuentasCorrientes';
import clientesMayoristasRouter from './routes/clientesMayoristas';
import gastosRouter from './routes/gastos';
import listasCompraRouter from './routes/listasCompra';
import listasPreciosRouter from './routes/listasPrecios';
import mermaRouter from './routes/merma';
import pedidosMayoristasRouter from './routes/pedidosMayoristas';
import pedidosSucursalRouter from './routes/pedidosSucursal';
import productosRouter from './routes/productos';
import proveedoresRouter from './routes/proveedores';
import reportesRouter from './routes/reportes';
import stockRouter from './routes/stock';
import sucursalesRouter from './routes/sucursales';
import transferenciasRouter from './routes/transferencias';
import tvRouter from './routes/tv';
import usuariosRouter from './routes/usuarios';
import ventasRouter from './routes/ventas';

const app = express();

// SEC1 · Punto 1: cabeceras de seguridad estándar (helmet) + CORS restringido
// al origen del front, no abierto a cualquiera. FRONT_ORIGIN se define en el
// .env (default http://localhost:5173, el puerto de `npm run dev` de Vite)
// — en producción es la URL de Vercel del front.
app.use(helmet());
const origenFront = process.env.FRONT_ORIGIN || 'http://localhost:5173';
app.use(cors({ origin: origenFront }));
// Las fotos de ticket viajan en base64 dentro del JSON (ver docs/handoff/S2.md):
// subimos el límite por defecto de express.json (100kb) para que entre una
// foto comprimida a ~1600px/calidad 0.7 más el resto del body con margen.
// F4 [#5]: 10mb (antes 6mb) — el PDF + la imagen de una Lista de precios con
// las ~250 filas del catálogo real, juntos en un mismo POST, pueden superar
// los 6mb con margen de sobra.
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, demo: MODO_DEMO });
});

// Demo pública: se puede recorrer todo, pero nada se guarda. Cualquier
// pedido que no sea de lectura se rechaza antes de llegar a las rutas (la
// única excepción es elegir el usuario de ejemplo con el que entrar).
if (MODO_DEMO) {
  app.use('/api', (req, res, next) => {
    const lectura = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    if (lectura || (req.method === 'POST' && req.path === '/auth/demo')) return next();
    return res.status(403).json({
      error: 'Es una demo: podés recorrer todas las pantallas, pero no se guardan cambios.',
    });
  });
}

app.use('/api/auth', authRouter);
app.use('/api/productos', productosRouter);
app.use('/api/proveedores', proveedoresRouter);
app.use('/api/usuarios', usuariosRouter);
app.use('/api/sucursales', sucursalesRouter);
app.use('/api/compras', comprasRouter);
app.use('/api/adjuntos', adjuntosRouter);
app.use('/api/stock', stockRouter);
app.use('/api/cuentas-corrientes', cuentasCorrientesRouter);
app.use('/api/merma', mermaRouter);
app.use('/api/conteos', conteosRouter);
app.use('/api/listas-compra', listasCompraRouter);
app.use('/api/listas-precios', listasPreciosRouter);
app.use('/api/pedidos-sucursal', pedidosSucursalRouter);
app.use('/api/transferencias', transferenciasRouter);
app.use('/api/clientes', clientesRouter);
app.use('/api/ventas', ventasRouter);
app.use('/api/gastos', gastosRouter);
app.use('/api/cierres-caja', cierresCajaRouter);
app.use('/api/clientes-mayoristas', clientesMayoristasRouter);
app.use('/api/pedidos-mayoristas', pedidosMayoristasRouter);
app.use('/api/caja', cajaRouter);
app.use('/api/reportes', reportesRouter);
app.use('/api/configuracion', configuracionRouter);
app.use('/api/tv', tvRouter);
app.use('/api/auditoria', auditoriaRouter);

// SEC1 · Punto 4: nada de stack ni mensaje interno llega al cliente en un
// 500 — el detalle real queda solo en el log del servidor, identificado con
// un id corto para poder buscarlo si Verdulería Ejemplo reporta el error. Va al final:
// Express lo reconoce como manejador de errores por tener 4 argumentos.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const id = Math.random().toString(36).slice(2, 10);
  console.error(`Error no controlado [${id}]:`, err);
  res.status(500).json({ error: 'Error interno', id });
});

export default app;
