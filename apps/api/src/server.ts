import app from './app';

// API_PORT (no PORT): así no choca con el PORT que algunas herramientas le
// pasan al front de Vite en desarrollo.
const PORT = process.env.API_PORT ? Number(process.env.API_PORT) : 3001;

app.listen(PORT, () => {
  console.log(`API de Verdulería Ejemplo escuchando en http://localhost:${PORT}`);
});
