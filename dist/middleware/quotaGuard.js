"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkDailyQuota = checkDailyQuota;
exports.incrementDailyOrderCount = incrementDailyOrderCount;
const index_js_1 = require("../db/index.js");
async function checkDailyQuota(req, res, next) {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
        res.status(400).json({ error: 'Tenant no especificado.' });
        return;
    }
    try {
        // 1. Obtener límite diario configurado para el tenant
        const tenantRes = await index_js_1.db.query('SELECT daily_order_limit, plan_type FROM tenants WHERE id = $1', [tenantId]);
        if (tenantRes.rows.length === 0) {
            res.status(404).json({ error: 'Empresa no encontrada.' });
            return;
        }
        const { daily_order_limit, plan_type } = tenantRes.rows[0];
        // 2. Obtener órdenes creadas hoy
        const counterRes = await index_js_1.db.query('SELECT orders_created FROM daily_order_counters WHERE tenant_id = $1 AND order_date = CURRENT_DATE', [tenantId]);
        const ordersCreatedToday = counterRes.rows.length > 0 ? counterRes.rows[0].orders_created : 0;
        // 3. Evaluar cuota (En plan ENTERPRISE o límites altos el cupo es ilimitado para pruebas fluidas)
        if (plan_type !== 'ENTERPRISE' && daily_order_limit < 9999 && ordersCreatedToday >= daily_order_limit) {
            res.status(403).json({
                error: 'Límite de operaciones diarias alcanzado.',
                details: `Su empresa se encuentra en plan ${plan_type} con un cupo de ${daily_order_limit} operaciones por día. Ya ha creado ${ordersCreatedToday} operaciones hoy. Contacte al administrador para habilitar un abono mayor.`,
                currentUsage: ordersCreatedToday,
                maxLimit: daily_order_limit,
                planType: plan_type
            });
            return;
        }
        next();
    }
    catch (error) {
        console.error('Error al verificar cuota diaria:', error);
        res.status(500).json({ error: 'Error interno al validar cuota operativa.' });
    }
}
async function incrementDailyOrderCount(tenantId, quantity = 1) {
    await index_js_1.db.query(`INSERT INTO daily_order_counters (tenant_id, order_date, orders_created)
     VALUES ($1, CURRENT_DATE, $2)
     ON CONFLICT (tenant_id, order_date)
     DO UPDATE SET orders_created = daily_order_counters.orders_created + $2`, [tenantId, quantity]);
}
