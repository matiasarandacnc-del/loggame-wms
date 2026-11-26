import { Request, Response, NextFunction } from 'express';
import { db } from '../db/index.js';
import { parsePostgresArray } from '../modules/auth.routes.js';

/**
 * Middleware para exigir permisos sobre una transacción SAP específica (ej. 'LT01', 'LS02N')
 * Verifica si el usuario tiene asignada la transacción en su perfil.
 */
export function requireSapTransaction(requiredTx: string | string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'No autenticado. Inicie sesión.' });
      return;
    }

    // El superadministrador global siempre tiene acceso
    if (req.user.role === 'SUPERADMIN') {
      next();
      return;
    }

    const txList = Array.isArray(requiredTx) ? requiredTx : [requiredTx];

    try {
      // Consultar transacciones autorizadas del usuario actual en DB
      const userRes = await db.query(
        'SELECT allowed_transactions, role FROM users WHERE id = $1',
        [req.user.id]
      );

      if (userRes.rows.length === 0) {
        res.status(404).json({ error: 'Usuario no encontrado.' });
        return;
      }

      const user = userRes.rows[0] as any;
      const allowed = parsePostgresArray(user.allowed_transactions);

      // Si el rol es CENTRAL y no tiene lista explícita, o si alguna de las TX requeridas está permitida:
      const hasPermission = txList.some(tx => allowed.includes(tx.toUpperCase()));

      if (!hasPermission) {
        res.status(403).json({
          error: `Acceso denegado: La transacción SAP [${txList.join(', ')}] no está autorizada para su usuario (${user.role}).`,
          requiredTransactions: txList,
          userAllowedTransactions: allowed
        });
        return;
      }

      next();
    } catch (err: any) {
      console.error('Error verificando permisos SAP:', err);
      res.status(500).json({ error: 'Error verificando autorización de transacción SAP.' });
    }
  };
}
