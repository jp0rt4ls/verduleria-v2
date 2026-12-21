// Se carga antes de las pruebas (ver "test" en package.json). Sin
// DATABASE_URL, las pruebas usan la base en memoria con db/seed y una
// contraseña al azar para los usuarios de ejemplo.
import crypto from 'crypto';

if (!process.env.DATABASE_URL) {
  process.env.PRUEBAS_EN_MEMORIA = '1';
  process.env.SEED_PASSWORD ??= crypto.randomBytes(12).toString('hex');
}
