import { Router } from 'express';
import { requiereRol } from '../middleware/auth';
import { obtener } from '../storage';

const router = Router();

// Devuelve el binario del adjunto (foto del ticket de una compra, firma/foto
// de un remito — S8, o comprobante de un gasto/retiro — S9). `repartidor` se
// agrega desde S8 porque es quien junta la firma/foto del remito; `cajero`
// desde S9 porque es quien carga y necesita revisar comprobantes de gasto y
// de retiro en /caja. No hay una validación fina de "es tuyo" a este nivel
// (mismo criterio laxo que ya tenía esta ruta con el camionero).
router.get('/:id', requiereRol('camionero', 'repartidor', 'cajero', 'dueno', 'admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const adjunto = await obtener(id);
    if (!adjunto) {
      return res.status(404).json({ error: 'Adjunto no encontrado' });
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type(adjunto.mime).send(adjunto.datos);
  } catch (err) {
    console.error('Error leyendo adjunto:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
