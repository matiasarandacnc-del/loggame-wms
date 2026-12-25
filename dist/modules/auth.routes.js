"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.parsePostgresArray = parsePostgresArray;
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const rateLimiter_js_1 = require("../middleware/rateLimiter.js");
const pickingStrategy_js_1 = require("./pickingStrategy.js");
function parsePostgresArray(val) {
    if (!val)
        return [];
    if (Array.isArray(val))
        return val;
    if (typeof val === 'string') {
        const cleaned = val.replace(/^\{|\}$/g, '').trim();
        if (!cleaned)
            return [];
        return cleaned.split(',').map(s => s.trim().replace(/^"|"$/g, ''));
    }
    return [];
}
const router = (0, express_1.Router)();
// 1. Registro de Nueva Empresa (Self-Service Onboarding en modo DEMO)
router.post('/register-tenant', rateLimiter_js_1.authRateLimiter, async (req, res) => {
    const { businessName, subdomain, adminUsername, adminPassword, adminFullName } = req.body;
    if (!businessName || !subdomain || !adminUsername || !adminPassword) {
        res.status(400).json({ error: 'Faltan datos obligatorios para el registro de la empresa.' });
        return;
    }
    const cleanSubdomain = subdomain.toLowerCase().trim().replace(/[^a-z0-9-]/g, '');
    try {
        // Comprobar si ya existe el subdominio
        const exists = await index_js_1.db.query('SELECT id FROM tenants WHERE subdomain = $1', [cleanSubdomain]);
        if (exists.rows.length > 0) {
            res.status(409).json({ error: 'El identificador o subdominio de empresa ya está en uso.' });
            return;
        }
        // Crear tenant en plan DEMO con 5 operaciones diarias
        const tenantRes = await index_js_1.db.query(`INSERT INTO tenants (business_name, subdomain, plan_type, daily_order_limit)
       VALUES ($1, $2, 'DEMO', 5)
       RETURNING id, business_name, subdomain, plan_type, daily_order_limit`, [businessName.trim(), cleanSubdomain]);
        const newTenant = tenantRes.rows[0];
        const passwordHash = await bcryptjs_1.default.hash(adminPassword, 10);
        // Crear usuario Central (administrador del tenant)
        const userRes = await index_js_1.db.query(`INSERT INTO users (tenant_id, username, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4, 'CENTRAL')
       RETURNING id, username, full_name, role`, [newTenant.id, adminUsername.trim(), passwordHash, adminFullName || adminUsername]);
        const adminUser = userRes.rows[0];
        // Generar token JWT
        const token = jsonwebtoken_1.default.sign({
            id: adminUser.id,
            tenantId: newTenant.id,
            role: adminUser.role,
            username: adminUser.username,
            fullName: adminUser.full_name
        }, auth_js_1.JWT_SECRET, { expiresIn: '7d' });
        res.status(201).json({
            message: 'Empresa registrada con éxito en Plan DEMO (5 operaciones diarias).',
            token,
            tenant: newTenant,
            user: adminUser
        });
    }
    catch (error) {
        console.error('Error registrando empresa:', error);
        res.status(500).json({ error: 'Error interno al crear la empresa.' });
    }
});
// 2. Login universal (Superadmin o Colaborador de Tenant)
router.post('/login', rateLimiter_js_1.authRateLimiter, async (req, res) => {
    const { username, password, subdomain } = req.body;
    if (!username || !password) {
        res.status(400).json({ error: 'Ingrese usuario y contraseña.' });
        return;
    }
    try {
        let query = `
      SELECT u.id, u.tenant_id, u.username, u.password_hash, u.full_name, u.role, u.is_active, u.allowed_transactions,
             u.gamification_enabled,
             t.business_name, t.subdomain, t.plan_type, t.daily_order_limit, t.is_active as tenant_active, t.settings,
             t.has_wms_stock_module
      FROM users u
      LEFT JOIN tenants t ON u.tenant_id = t.id
      WHERE u.username = $1
    `;
        const params = [username.trim()];
        if (subdomain) {
            query += ` AND (t.subdomain = $2 OR u.role = 'SUPERADMIN')`;
            params.push(subdomain.toLowerCase().trim());
        }
        query += ' LIMIT 1';
        const result = await index_js_1.db.query(query, params);
        if (result.rows.length === 0) {
            res.status(401).json({ error: 'Usuario o credenciales inválidas.' });
            return;
        }
        const user = result.rows[0];
        if (!user.is_active) {
            res.status(403).json({ error: 'Este usuario se encuentra inactivo.' });
            return;
        }
        if (user.tenant_id && !user.tenant_active) {
            res.status(403).json({ error: 'La cuenta de su empresa ha sido suspendida por el administrador.' });
            return;
        }
        const match = await bcryptjs_1.default.compare(password, user.password_hash);
        if (!match) {
            res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
            return;
        }
        const token = jsonwebtoken_1.default.sign({
            id: user.id,
            tenantId: user.tenant_id,
            role: user.role,
            username: user.username,
            fullName: user.full_name
        }, auth_js_1.JWT_SECRET, { expiresIn: '7d' });
        res.clearCookie('token');
        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                fullName: user.full_name,
                role: user.role,
                tenantId: user.tenant_id,
                allowedTransactions: parsePostgresArray(user.allowed_transactions),
                gamificationEnabled: Boolean(user.gamification_enabled)
            },
            tenant: user.tenant_id ? {
                id: user.tenant_id,
                businessName: user.business_name,
                subdomain: user.subdomain,
                planType: user.plan_type,
                dailyOrderLimit: user.daily_order_limit,
                settings: user.settings,
                hasWmsStockModule: Boolean(user.has_wms_stock_module)
            } : null
        });
    }
    catch (error) {
        console.error('Error en login:', error);
        res.status(500).json({ error: 'Error interno en autenticación.' });
    }
});
// 3. Obtener perfil actual y estado de cuota
router.get('/me', auth_js_1.authMiddleware, async (req, res) => {
    try {
        const userRes = await index_js_1.db.query(`SELECT u.id, u.username, u.full_name, u.role, u.status, u.tenant_id, u.allowed_transactions,
              u.gamification_enabled,
              t.business_name, t.subdomain, t.plan_type, t.daily_order_limit, t.settings,
              t.has_wms_stock_module
       FROM users u
       LEFT JOIN tenants t ON u.tenant_id = t.id
       WHERE u.id = $1`, [req.user.id]);
        if (userRes.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado.' });
            return;
        }
        const user = userRes.rows[0];
        user.allowed_transactions = parsePostgresArray(user.allowed_transactions);
        // Calcular prefijo obligatorio de 4 letras del tenant/proyecto
        let tenantPrefix = 'LOGI';
        if (user.subdomain) {
            tenantPrefix = user.subdomain.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
        }
        else if (user.business_name) {
            tenantPrefix = user.business_name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
        }
        user.tenant_prefix = tenantPrefix;
        let quotaInfo = null;
        if (user.tenant_id) {
            const counterRes = await index_js_1.db.query('SELECT orders_created FROM daily_order_counters WHERE tenant_id = $1 AND order_date = CURRENT_DATE', [user.tenant_id]);
            const ordersToday = counterRes.rows.length > 0 ? counterRes.rows[0].orders_created : 0;
            quotaInfo = {
                limit: user.daily_order_limit,
                usedToday: ordersToday,
                remainingToday: Math.max(0, user.daily_order_limit - ordersToday),
                planType: user.plan_type
            };
        }
        res.clearCookie('token');
        res.json({ user, quota: quotaInfo });
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener sesión.' });
    }
});
// 3.1 Heartbeat / Pulso de actividad del usuario en tiempo real
router.post('/heartbeat', auth_js_1.authMiddleware, async (req, res) => {
    try {
        await index_js_1.db.query('UPDATE users SET last_activity_at = CURRENT_TIMESTAMP WHERE id = $1', [req.user.id]);
        res.clearCookie('token');
        res.json({ status: 'ok', timestamp: new Date().toISOString() });
    }
    catch (err) {
        res.status(500).json({ error: 'Error registrando actividad.' });
    }
});
// 4. Gestión de Colaboradores del Tenant (Crear y Listar con Presencia y Actividad en Vivo)
router.get('/users', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    try {
        const result = await index_js_1.db.query(`SELECT u.id, u.username, u.full_name, u.email, u.role, u.status, u.is_active, u.allowed_transactions, u.created_at,
              u.last_activity_at, u.qualified_roles, u.auto_reassignment_enabled, u.last_reassigned_at,
              u.gamification_enabled,
              EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - u.last_activity_at))::int as seconds_since_activity,
              (SELECT order_number FROM work_orders WHERE assigned_user_id = u.id AND status = 'IN_PROGRESS' LIMIT 1) as active_order_number
       FROM users u
       WHERE u.tenant_id = $1
       ORDER BY CASE u.role WHEN 'CENTRAL' THEN 1 WHEN 'PICKER' THEN 2 WHEN 'FORKLIFT' THEN 3 ELSE 4 END, u.full_name ASC`, [req.user.tenantId]);
        const usersWithParsedTx = result.rows.map((u) => ({
            ...u,
            allowed_transactions: parsePostgresArray(u.allowed_transactions),
            qualified_roles: parsePostgresArray(u.qualified_roles),
            gamification_enabled: Boolean(u.gamification_enabled)
        }));
        res.json(usersWithParsedTx);
    }
    catch (error) {
        res.status(500).json({ error: 'Error obteniendo colaboradores.' });
    }
});
router.post('/users', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const { username, password, fullName, role, email, allowedTransactions, qualifiedRoles, autoReassignmentEnabled } = req.body;
    if (!username || !password || !fullName || !role) {
        res.status(400).json({ error: 'Todos los campos obligatorios (nombre, usuario, clave, rol) son requeridos.' });
        return;
    }
    const allowedRoles = ['PICKER', 'FORKLIFT', 'CHECKER', 'INVENTORY_LEAD', 'RECEIVING', 'GUARD', 'MONITOR', 'CENTRAL'];
    if (!allowedRoles.includes(role)) {
        res.status(400).json({ error: `Rol no válido. Permitidos: ${allowedRoles.join(', ')}` });
        return;
    }
    try {
        // 1. Obtener y calcular prefijo de 4 letras obligatorio del tenant/proyecto
        let prefix = 'logi';
        if (req.user.tenantId) {
            const tRes = await index_js_1.db.query('SELECT business_name, subdomain FROM tenants WHERE id = $1', [req.user.tenantId]);
            if (tRes.rows.length > 0) {
                const t = tRes.rows[0];
                const candidate = t.subdomain || t.business_name || 'logi';
                prefix = candidate.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toLowerCase();
            }
        }
        let cleanUsername = username.trim().toLowerCase();
        // Forzar que el usuario comience obligatoriamente con el prefijo del proyecto (ej: logi_carlos)
        if (!cleanUsername.startsWith(`${prefix}_`)) {
            const stripped = cleanUsername.replace(new RegExp(`^${prefix}_?`), '').replace(/^_+/, '');
            cleanUsername = `${prefix}_${stripped}`;
        }
        // Verificar si ya existe ese nombre de usuario exacto en el sistema
        const existing = await index_js_1.db.query('SELECT id FROM users WHERE username = $1', [cleanUsername]);
        if (existing.rows.length > 0) {
            res.status(409).json({ error: `El usuario '${cleanUsername}' ya está en uso. Por favor elija otro nombre.` });
            return;
        }
        const passwordHash = await bcryptjs_1.default.hash(password, 10);
        const txs = Array.isArray(allowedTransactions) ? allowedTransactions : ['LS02N', 'LS24', 'LS26', 'LT01', 'LT03', 'LT12', 'MIGO', 'MMBE', 'MB51', 'VL06O'];
        const quals = Array.isArray(qualifiedRoles) && qualifiedRoles.length > 0 ? qualifiedRoles : [role];
        const autoReassign = autoReassignmentEnabled !== undefined ? Boolean(autoReassignmentEnabled) : true;
        const result = await index_js_1.db.query(`INSERT INTO users (tenant_id, username, password_hash, full_name, role, email, allowed_transactions, qualified_roles, auto_reassignment_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, username, full_name, email, role, status, is_active, allowed_transactions, qualified_roles, auto_reassignment_enabled, created_at`, [req.user.tenantId, cleanUsername, passwordHash, fullName.trim(), role, email?.trim() || null, txs, quals, autoReassign]);
        const newUser = result.rows[0];
        newUser.allowed_transactions = parsePostgresArray(newUser.allowed_transactions);
        newUser.qualified_roles = parsePostgresArray(newUser.qualified_roles);
        res.status(201).json(newUser);
    }
    catch (error) {
        if (error.code === '23505') {
            res.status(409).json({ error: 'El nombre de usuario ya existe en su empresa.' });
            return;
        }
        res.status(500).json({ error: 'Error creando colaborador.' });
    }
});
// 4.1 Modificar Colaborador y Gestionar Claves (Jefe de Operaciones / Central / Líderes)
router.patch('/users/:id', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const targetUserId = req.params.id;
    const { fullName, username, email, role, newPassword, isActive, qualifiedRoles, autoReassignmentEnabled, gamificationEnabled } = req.body;
    try {
        // Validar pertenencia al mismo tenant salvo que sea SUPERADMIN
        const userCheck = await index_js_1.db.query('SELECT id, tenant_id, username, role, qualified_roles FROM users WHERE id = $1', [targetUserId]);
        if (userCheck.rows.length === 0) {
            res.status(404).json({ error: 'Colaborador no encontrado.' });
            return;
        }
        const existingUser = userCheck.rows[0];
        if (req.user.role !== 'SUPERADMIN' && existingUser.tenant_id !== req.user.tenantId) {
            res.status(403).json({ error: 'No tienes permisos para modificar usuarios de otra empresa.' });
            return;
        }
        // Proteger contra degradación de la cuenta supervisora central del almacén
        if (existingUser.username === 'central' && role && role !== 'CENTRAL') {
            res.status(400).json({
                error: '🔒 Operación Denegada: La cuenta Jefe de Operaciones (@central) es la administradora central del almacén y no puede ser degradada a tareas operativas de piso.'
            });
            return;
        }
        const updates = [];
        const params = [];
        if (fullName && String(fullName).trim().length > 0) {
            params.push(String(fullName).trim());
            updates.push(`full_name = $${params.length}`);
        }
        if (username && String(username).trim().length > 0) {
            let cleanUsername = String(username).trim().toLowerCase();
            if (existingUser.username !== 'central' && existingUser.username !== 'superadmin') {
                let prefix = 'logi';
                if (existingUser.tenant_id) {
                    const tRes = await index_js_1.db.query('SELECT business_name, subdomain FROM tenants WHERE id = $1', [existingUser.tenant_id]);
                    if (tRes.rows.length > 0) {
                        const t = tRes.rows[0];
                        const candidate = t.subdomain || t.business_name || 'logi';
                        prefix = candidate.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toLowerCase();
                    }
                }
                if (!cleanUsername.startsWith(`${prefix}_`)) {
                    const stripped = cleanUsername.replace(new RegExp(`^${prefix}_?`), '').replace(/^_+/, '');
                    cleanUsername = `${prefix}_${stripped}`;
                }
            }
            params.push(cleanUsername);
            updates.push(`username = $${params.length}`);
        }
        if (email !== undefined) {
            const cleanEmail = email && String(email).trim().length > 0 ? String(email).trim().toLowerCase() : null;
            params.push(cleanEmail);
            updates.push(`email = $${params.length}`);
        }
        if (role) {
            const allowedRoles = ['PICKER', 'FORKLIFT', 'CHECKER', 'INVENTORY_LEAD', 'RECEIVING', 'GUARD', 'MONITOR', 'CENTRAL'];
            if (!allowedRoles.includes(role)) {
                res.status(400).json({ error: `Rol no válido. Permitidos: ${allowedRoles.join(', ')}` });
                return;
            }
            // Polifuncionalidad: Si se asigna un rol, verificar si está capacitado o si el supervisor lo capacita ahora
            const incomingQualifications = qualifiedRoles ? parsePostgresArray(qualifiedRoles) : null;
            const currentQualifications = parsePostgresArray(existingUser.qualified_roles);
            const isQualified = (incomingQualifications && incomingQualifications.includes(role)) ||
                currentQualifications.includes(role) ||
                existingUser.role === role ||
                req.user.role === 'CENTRAL' ||
                req.user.role === 'SUPERADMIN';
            if (!isQualified) {
                res.status(403).json({
                    error: `⛔ Operación Denegada: El colaborador no tiene registrada la capacitación para el perfil "${role}". Active primero este perfil en sus Calificaciones.`
                });
                return;
            }
            params.push(role);
            updates.push(`role = $${params.length}`);
        }
        if (qualifiedRoles !== undefined && Array.isArray(qualifiedRoles)) {
            params.push(qualifiedRoles);
            updates.push(`qualified_roles = $${params.length}`);
        }
        if (autoReassignmentEnabled !== undefined) {
            params.push(Boolean(autoReassignmentEnabled));
            updates.push(`auto_reassignment_enabled = $${params.length}`);
        }
        if (gamificationEnabled !== undefined) {
            params.push(Boolean(gamificationEnabled));
            updates.push(`gamification_enabled = $${params.length}`);
        }
        if (isActive !== undefined) {
            params.push(Boolean(isActive));
            updates.push(`is_active = $${params.length}`);
        }
        if (req.body.allowedTransactions !== undefined && Array.isArray(req.body.allowedTransactions)) {
            params.push(req.body.allowedTransactions);
            updates.push(`allowed_transactions = $${params.length}`);
        }
        if (newPassword && String(newPassword).trim().length > 0) {
            const hash = await bcryptjs_1.default.hash(String(newPassword).trim(), 10);
            params.push(hash);
            updates.push(`password_hash = $${params.length}`);
        }
        if (updates.length === 0) {
            res.status(400).json({ error: 'No se enviaron campos para actualizar.' });
            return;
        }
        params.push(targetUserId);
        const query = `
      UPDATE users
      SET ${updates.join(', ')}
      WHERE id = $${params.length}
      RETURNING id, username, full_name, email, role, status, is_active, allowed_transactions, qualified_roles, auto_reassignment_enabled, last_reassigned_at, gamification_enabled
    `;
        const result = await index_js_1.db.query(query, params);
        const updatedUser = result.rows[0];
        if (updatedUser) {
            updatedUser.allowed_transactions = parsePostgresArray(updatedUser.allowed_transactions);
            updatedUser.qualified_roles = parsePostgresArray(updatedUser.qualified_roles);
        }
        res.clearCookie('token');
        res.json({
            message: 'Colaborador y credenciales actualizadas con éxito.',
            user: updatedUser,
            passwordReset: Boolean(newPassword && String(newPassword).trim().length > 0)
        });
    }
    catch (error) {
        if (error.code === '23505') {
            res.status(409).json({ error: 'El nombre de usuario ya está en uso en esta empresa.' });
            return;
        }
        console.error('Error actualizando colaborador:', error);
        res.status(500).json({ error: 'Error interno al actualizar colaborador.' });
    }
});
// 5. Actualizar estado operativo del colaborador (Disponible, Ocupado, En Pausa)
router.patch('/users/status', auth_js_1.authMiddleware, async (req, res) => {
    const { status } = req.body;
    const validStatus = ['AVAILABLE', 'BUSY', 'PAUSED', 'OFFLINE'];
    if (!validStatus.includes(status)) {
        res.status(400).json({ error: 'Estado no válido.' });
        return;
    }
    try {
        await index_js_1.db.query('UPDATE users SET status = $1 WHERE id = $2', [status, req.user.id]);
        res.clearCookie('token');
        res.json({ message: 'Estado actualizado', status });
    }
    catch (error) {
        res.status(500).json({ error: 'Error actualizando estado.' });
    }
});
// 6. Consultar Catálogo de Estrategias de Picking disponibles
router.get('/tenant/picking-strategies', auth_js_1.authMiddleware, (_req, res) => {
    res.json(Object.values(pickingStrategy_js_1.PICKING_STRATEGIES));
});
// 7. Actualizar Configuración General de la Empresa (Checks de automatización, validación, stock negativo y estrategia de picking)
router.patch('/tenant/settings', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { requireLocationScan, autoReplenishment, autoInventoryCount, pickingStrategy, allowNegativeStock } = req.body;
    try {
        const curRes = await index_js_1.db.query('SELECT settings, picking_strategy FROM tenants WHERE id = $1', [tenantId]);
        if (curRes.rows.length === 0) {
            res.status(404).json({ error: 'Empresa no encontrada.' });
            return;
        }
        const currentSettings = curRes.rows[0].settings || {};
        const validStrategy = pickingStrategy && pickingStrategy_js_1.PICKING_STRATEGIES[String(pickingStrategy).toUpperCase()]
            ? String(pickingStrategy).toUpperCase()
            : (currentSettings.picking_strategy || 'FIFO');
        const newSettings = {
            ...currentSettings,
            picking_strategy: validStrategy,
            require_location_scan: requireLocationScan !== undefined ? Boolean(requireLocationScan) : currentSettings.require_location_scan,
            auto_create_replenishment_on_shortage: autoReplenishment !== undefined ? Boolean(autoReplenishment) : currentSettings.auto_create_replenishment_on_shortage,
            auto_create_inventory_count_on_shortage: autoInventoryCount !== undefined ? Boolean(autoInventoryCount) : currentSettings.auto_create_inventory_count_on_shortage,
            allow_negative_stock: allowNegativeStock !== undefined ? Boolean(allowNegativeStock) : Boolean(currentSettings.allow_negative_stock)
        };
        await index_js_1.db.query('UPDATE tenants SET settings = $1, picking_strategy = $2 WHERE id = $3', [JSON.stringify(newSettings), validStrategy, tenantId]);
        res.clearCookie('token');
        res.json({ message: 'Configuraciones de empresa actualizadas.', settings: newSettings });
    }
    catch (error) {
        res.status(500).json({ error: 'Error actualizando configuraciones.' });
    }
});
exports.default = router;
