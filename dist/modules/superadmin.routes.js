"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const router = (0, express_1.Router)();
// Todas las rutas de este router exigen rol SUPERADMIN
router.use(auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['SUPERADMIN']));
// 1. Métricas Globales del SaaS (Para el Dueño)
router.get('/metrics', async (_req, res) => {
    try {
        const tenantsCountRes = await index_js_1.db.query('SELECT COUNT(*) as total FROM tenants');
        const activeTenantsRes = await index_js_1.db.query('SELECT COUNT(*) as total FROM tenants WHERE is_active = true');
        const todayOrdersRes = await index_js_1.db.query('SELECT COALESCE(SUM(orders_created), 0) as total FROM daily_order_counters WHERE order_date = CURRENT_DATE');
        const totalOrdersRes = await index_js_1.db.query('SELECT COUNT(*) as total FROM work_orders');
        res.json({
            totalTenants: Number(tenantsCountRes.rows[0].total),
            activeTenants: Number(activeTenantsRes.rows[0].total),
            ordersProcessedToday: Number(todayOrdersRes.rows[0].total),
            allTimeOrders: Number(totalOrdersRes.rows[0].total)
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error obteniendo métricas de plataforma.' });
    }
});
// 2. Listado de Empresas con su Consumo y Límites
router.get('/tenants', async (_req, res) => {
    try {
        const query = `
      SELECT t.id, t.business_name, t.subdomain, t.plan_type, t.daily_order_limit,
             t.is_active, t.created_at, t.settings, t.has_wms_stock_module,
             COALESCE(c.orders_created, 0) as orders_today,
             (SELECT COUNT(*) FROM users WHERE tenant_id = t.id) as user_count,
             (SELECT COUNT(*) FROM work_orders WHERE tenant_id = t.id) as total_orders,
             (SELECT COUNT(*) FROM storage_bins WHERE tenant_id = t.id) as total_storage_bins
      FROM tenants t
      LEFT JOIN daily_order_counters c ON t.id = c.tenant_id AND c.order_date = CURRENT_DATE
      ORDER BY t.created_at DESC
    `;
        const result = await index_js_1.db.query(query);
        res.json(result.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al listar inquilinos.' });
    }
});
// 2.1. Habilitar o Deshabilitar Módulo WMS (Stock, Ubicaciones y Simulación SAP) para un Tenant
router.patch('/tenants/:id/wms-module', async (req, res) => {
    const { id } = req.params;
    const { enabled } = req.body;
    try {
        const isEnabled = Boolean(enabled);
        const updRes = await index_js_1.db.query(`UPDATE tenants
       SET has_wms_stock_module = $1
       WHERE id = $2
       RETURNING id, business_name, subdomain, has_wms_stock_module`, [isEnabled, id]);
        if (updRes.rows.length === 0) {
            res.status(404).json({ error: 'Empresa no encontrada.' });
            return;
        }
        const tenant = updRes.rows[0];
        res.json({
            success: true,
            message: `Módulo WMS ${isEnabled ? 'HABILITADO' : 'DESHABILITADO'} para ${tenant.business_name}.`,
            tenant
        });
    }
    catch (error) {
        console.error('Error al actualizar módulo WMS:', error);
        res.status(500).json({ error: 'Error actualizando suscripción al módulo WMS.' });
    }
});
// 3. Modificar Plan y Límite Diario de una Empresa (Habilitar más operaciones por abono)
router.patch('/tenants/:id/plan', async (req, res) => {
    const { id } = req.params;
    const { dailyOrderLimit, planType, settings } = req.body;
    if (dailyOrderLimit === undefined && !planType && !settings) {
        res.status(400).json({ error: 'Debe especificar el nuevo límite de operaciones, plan o configuraciones.' });
        return;
    }
    try {
        const updates = [];
        const params = [];
        if (dailyOrderLimit !== undefined) {
            params.push(Math.max(1, Number(dailyOrderLimit)));
            updates.push(`daily_order_limit = $${params.length}`);
        }
        if (planType) {
            params.push(planType.toUpperCase());
            updates.push(`plan_type = $${params.length}`);
        }
        if (settings) {
            params.push(JSON.stringify(settings));
            updates.push(`settings = $${params.length}`);
        }
        params.push(id);
        const query = `
      UPDATE tenants 
      SET ${updates.join(', ')} 
      WHERE id = $${params.length}
      RETURNING id, business_name, plan_type, daily_order_limit, settings
    `;
        const result = await index_js_1.db.query(query, params);
        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Empresa no encontrada.' });
            return;
        }
        res.json({
            message: 'Plan y cupo operativo de la empresa actualizados correctamente.',
            tenant: result.rows[0]
        });
    }
    catch (error) {
        console.error('Error al actualizar plan:', error);
        res.status(500).json({ error: 'Error al actualizar el límite de operaciones.' });
    }
});
// 4. Activar / Suspender Empresa
router.patch('/tenants/:id/status', async (req, res) => {
    const { id } = req.params;
    const { isActive } = req.body;
    try {
        const result = await index_js_1.db.query('UPDATE tenants SET is_active = $1 WHERE id = $2 RETURNING id, business_name, is_active', [Boolean(isActive), id]);
        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Empresa no encontrada.' });
            return;
        }
        res.json({
            message: `Empresa ${isActive ? 'reactivada' : 'suspendida'} con éxito.`,
            tenant: result.rows[0]
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error cambiando estado de la empresa.' });
    }
});
// 5. Crear Nueva Empresa Inquilina desde el Panel Superadmin
router.post('/tenants', async (req, res) => {
    const { businessName, subdomain, planType, dailyOrderLimit, adminUsername, adminPassword, adminFullName } = req.body;
    if (!businessName || !subdomain || !adminUsername || !adminPassword) {
        res.status(400).json({ error: 'Faltan campos obligatorios: Nombre de empresa, subdominio, usuario admin y contraseña.' });
        return;
    }
    const cleanSubdomain = String(subdomain).toLowerCase().trim().replace(/[^a-z0-9-]/g, '');
    if (!cleanSubdomain) {
        res.status(400).json({ error: 'El subdominio o identificador no es válido.' });
        return;
    }
    try {
        const exists = await index_js_1.db.query('SELECT id FROM tenants WHERE subdomain = $1', [cleanSubdomain]);
        if (exists.rows.length > 0) {
            res.status(409).json({ error: `El subdominio '${cleanSubdomain}' ya está en uso por otra empresa.` });
            return;
        }
        const limit = Math.max(1, Number(dailyOrderLimit) || 5);
        const plan = (planType || 'DEMO').toUpperCase();
        const tenantRes = await index_js_1.db.query(`INSERT INTO tenants (business_name, subdomain, plan_type, daily_order_limit)
       VALUES ($1, $2, $3, $4)
       RETURNING id, business_name, subdomain, plan_type, daily_order_limit, created_at`, [businessName.trim(), cleanSubdomain, plan, limit]);
        const newTenant = tenantRes.rows[0];
        const passwordHash = await bcryptjs_1.default.hash(adminPassword, 10);
        const userRes = await index_js_1.db.query(`INSERT INTO users (tenant_id, username, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4, 'CENTRAL')
       RETURNING id, username, full_name, role`, [newTenant.id, adminUsername.trim(), passwordHash, adminFullName?.trim() || adminUsername.trim()]);
        const adminUser = userRes.rows[0];
        res.status(201).json({
            message: `Empresa "${newTenant.business_name}" creada con éxito. Plan: ${newTenant.plan_type} (${newTenant.daily_order_limit} ops/día).`,
            tenant: newTenant,
            adminUser
        });
    }
    catch (error) {
        console.error('Error al crear empresa inquilina:', error);
        res.status(500).json({ error: 'Error interno al registrar la empresa.' });
    }
});
// 6. Listar Jefes de Central / Administradores de una Empresa
router.get('/tenants/:id/admins', async (req, res) => {
    const { id } = req.params;
    try {
        const result = await index_js_1.db.query(`SELECT id, username, full_name, role, status, is_active, created_at, last_activity_at
       FROM users
       WHERE tenant_id = $1 AND role = 'CENTRAL'
       ORDER BY created_at ASC`, [id]);
        res.json(result.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al listar administradores de la empresa.' });
    }
});
// 7. Modificar / Resetear Usuario y Contraseña de un Jefe de Central
router.patch('/tenants/:id/admins/:userId', async (req, res) => {
    const { id, userId } = req.params;
    const { username, fullName, newPassword, isActive } = req.body;
    try {
        const updates = [];
        const params = [];
        if (username) {
            params.push(String(username).trim());
            updates.push(`username = $${params.length}`);
        }
        if (fullName) {
            params.push(String(fullName).trim());
            updates.push(`full_name = $${params.length}`);
        }
        if (newPassword && String(newPassword).trim().length > 0) {
            const hash = await bcryptjs_1.default.hash(String(newPassword).trim(), 10);
            params.push(hash);
            updates.push(`password_hash = $${params.length}`);
        }
        if (isActive !== undefined) {
            params.push(Boolean(isActive));
            updates.push(`is_active = $${params.length}`);
        }
        if (updates.length === 0) {
            res.status(400).json({ error: 'No se enviaron datos para actualizar.' });
            return;
        }
        params.push(userId);
        params.push(id);
        const query = `
      UPDATE users 
      SET ${updates.join(', ')} 
      WHERE id = $${params.length - 1} AND tenant_id = $${params.length}
      RETURNING id, username, full_name, role, is_active
    `;
        const result = await index_js_1.db.query(query, params);
        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Usuario administrador no encontrado en esta empresa.' });
            return;
        }
        res.json({
            message: 'Credenciales del Jefe de Central actualizadas con éxito.',
            user: result.rows[0],
            passwordReset: Boolean(newPassword)
        });
    }
    catch (error) {
        if (error.code === '23505') {
            res.status(409).json({ error: 'El nombre de usuario ya está en uso en esta empresa.' });
            return;
        }
        console.error('Error actualizando credenciales de admin:', error);
        res.status(500).json({ error: 'Error al actualizar credenciales.' });
    }
});
// 8. Crear Nuevo Jefe de Central para una Empresa Existente
router.post('/tenants/:id/admins', async (req, res) => {
    const { id } = req.params;
    const { username, password, fullName } = req.body;
    if (!username || !password || !fullName) {
        res.status(400).json({ error: 'Nombre completo, usuario y contraseña son requeridos.' });
        return;
    }
    try {
        const hash = await bcryptjs_1.default.hash(password, 10);
        const result = await index_js_1.db.query(`INSERT INTO users (tenant_id, username, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4, 'CENTRAL')
       RETURNING id, username, full_name, role, is_active, created_at`, [id, username.trim(), hash, fullName.trim()]);
        res.status(201).json({
            message: 'Nuevo Jefe de Central agregado con éxito.',
            user: result.rows[0]
        });
    }
    catch (error) {
        if (error.code === '23505') {
            res.status(409).json({ error: 'El nombre de usuario ya existe en esta empresa.' });
            return;
        }
        res.status(500).json({ error: 'Error agregando nuevo administrador.' });
    }
});
exports.default = router;
