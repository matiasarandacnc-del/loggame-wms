"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireSapTransaction = requireSapTransaction;
const index_js_1 = require("../db/index.js");
const auth_routes_js_1 = require("../modules/auth.routes.js");
/**
 * Middleware para exigir permisos sobre una transacción SAP específica (ej. 'LT01', 'LS02N')
 * Verifica si el usuario tiene asignada la transacción en su perfil.
 */
function requireSapTransaction(requiredTx) {
    return async (req, res, next) => {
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
            const userRes = await index_js_1.db.query('SELECT allowed_transactions, role FROM users WHERE id = $1', [req.user.id]);
            if (userRes.rows.length === 0) {
                res.status(404).json({ error: 'Usuario no encontrado.' });
                return;
            }
            const user = userRes.rows[0];
            const allowed = (0, auth_routes_js_1.parsePostgresArray)(user.allowed_transactions);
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
        }
        catch (err) {
            console.error('Error verificando permisos SAP:', err);
            res.status(500).json({ error: 'Error verificando autorización de transacción SAP.' });
        }
    };
}
