import rateLimit from 'express-rate-limit';

// Limitador de intentos para endpoints de autenticación (Login y Registro)
export const authRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 15, // máximo 15 peticiones por minuto por IP
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Demasiadas solicitudes de autenticación en poco tiempo. Por seguridad, espere 1 minuto e intente de nuevo.'
  }
});
