"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.JWT_SECRET = void 0;
exports.authMiddleware = authMiddleware;
exports.requireRole = requireRole;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
exports.JWT_SECRET = process.env.JWT_SECRET || 'wms-saas-super-secure-secret-key-2026';
function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization;
    const token = authHeader
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : req.cookies?.token;
    if (!token) {
        res.status(401).json({ error: 'No autenticado. Inicie sesión.' });
        return;
    }
    try {
        const payload = jsonwebtoken_1.default.verify(token, exports.JWT_SECRET);
        req.user = payload;
        next();
    }
    catch (err) {
        res.status(401).json({ error: 'Token inválido o expirado.' });
    }
}
function requireRole(allowedRoles) {
    return (req, res, next) => {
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
