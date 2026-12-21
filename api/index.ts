// Función serverless de Vercel. Vercel expone este archivo (api/index.ts) en
// la ruta /api, y vercel.json reescribe /api/(.*) hacia acá.
//
// Export directo compatible con @vercel/node: una app de Express es en sí
// misma una función (req, res) => void, así que no hace falta serverless-http.
import app from '../apps/api/src/app';

export default app;
