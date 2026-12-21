// Carga el .env de la raíz del repo, sin importar desde dónde se ejecute
// (dev local, dist compilado, o la función serverless en /api).
// Este módulo se importa primero, antes de leer cualquier process.env.*,
// desde apps/api/src/app.ts.
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
