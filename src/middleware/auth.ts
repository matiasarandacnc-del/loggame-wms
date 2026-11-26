import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

export const JWT_SECRET = process.env.JWT_SECRET || 'wms-saas-super-secure-secret-key-2026';

export interface AuthenticatedUser {
  id: string;
  tenantId: string | null;
  role: 'SUPERADMIN' | 'CENTRAL' | 'PICKER' | 'FORKLIFT' | 'CHECKER' | 'INVENTORY_LEAD' | 'RECEIVING' | 'SUPPLIER';
  username: string;
  fullName: string;
  supplierId?: string;
  taxId?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const token = authHeader
    ? authHeader.replace(/^Bearer\s+/i, '').trim()
    : req.cookies?.token;

  if (!token) {
    res.status(401).json({ error: 'No autenticado. Inicie sesión.' });
    return;
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET) as AuthenticatedUser;
    req.user = payload;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Token inválido o expirado.' });
  }
}

export function requireRole(allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'No autenticado.' });
      return;
    }

    if (req.user.role === 'SUPERADMIN' || allowedRoles.includes(req.user.role)) {
      next();
      return;
    }

    res.status(403).json({ error: 'Acceso denegado: permisos insuficientes para este rol.' });
  };
}
