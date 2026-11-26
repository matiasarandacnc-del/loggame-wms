"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.diagnoseWorkforce = diagnoseWorkforce;
exports.evaluateWorkforceOnTaskCompletion = evaluateWorkforceOnTaskCompletion;
exports.executeReassignment = executeReassignment;
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const auth_routes_js_1 = require("./auth.routes.js");
const router = (0, express_1.Router)();
/**
 * Motor central de diagnóstico de telemetría de dotación operativa
 */
async function diagnoseWorkforce(tenantId) {
    // 1. Obtener configuraciones de la empresa
    const tenantRes = await index_js_1.db.query(`SELECT telemetry_reassignment_mode, telemetry_reassignment_priority, picking_productivity_units_per_hour
     FROM tenants WHERE id = $1`, [tenantId]);
    const tenantRow = tenantRes.rows[0] || {};
    const mode = tenantRow.telemetry_reassignment_mode || 'MANUAL';
    const rawPriority = (0, auth_routes_js_1.parsePostgresArray)(tenantRow.telemetry_reassignment_priority);
    const priorityList = rawPriority.length > 0 ? rawPriority : ['PICKER', 'FORKLIFT', 'CHECKER', 'RECEIVING'];
    const productivityRate = Number(tenantRow.picking_productivity_units_per_hour) || 60;
    // 2. Colaboradores activos por rol
    const usersRes = await index_js_1.db.query(`SELECT id, username, full_name, role, status, qualified_roles, auto_reassignment_enabled, last_reassigned_at,
            (SELECT order_number FROM work_orders WHERE assigned_user_id = users.id AND status = 'IN_PROGRESS' LIMIT 1) as active_order
     FROM users
     WHERE tenant_id = $1 AND is_active = true AND role != 'CENTRAL' AND role != 'SUPERADMIN'`, [tenantId]);
    const activeStaff = usersRes.rows.map((u) => ({
        ...u,
        qualified_roles: (0, auth_routes_js_1.parsePostgresArray)(u.qualified_roles)
    }));
    const staffByRole = {
        PICKER: activeStaff.filter(u => u.role === 'PICKER'),
        FORKLIFT: activeStaff.filter(u => u.role === 'FORKLIFT'),
        CHECKER: activeStaff.filter(u => u.role === 'CHECKER'),
        RECEIVING: activeStaff.filter(u => u.role === 'RECEIVING'),
        INVENTORY_LEAD: activeStaff.filter(u => u.role === 'INVENTORY_LEAD')
    };
    // 3. Telemetría de Carga en Picking
    const pickingWorkloadRes = await index_js_1.db.query(`SELECT COUNT(DISTINCT wo.id) as pending_orders,
            COALESCE(SUM(ol.expected_qty - COALESCE(ol.confirmed_qty, 0)), 0) as pending_units
     FROM work_orders wo
     JOIN order_lines ol ON wo.id = ol.work_order_id
     WHERE wo.tenant_id = $1 AND wo.task_type = 'PICKING' AND wo.status IN ('PENDING', 'IN_PROGRESS')`, [tenantId]);
    const pickingUnits = Number(pickingWorkloadRes.rows[0]?.pending_units || 0);
    const pickingOrders = Number(pickingWorkloadRes.rows[0]?.pending_orders || 0);
    // Requeridos en Picking: basado en unidades pendientes vs rendimiento/hora
    const calcPickersReq = pickingUnits > 0 ? Math.max(1, Math.ceil(pickingUnits / productivityRate)) : (pickingOrders > 0 ? 1 : 0);
    // 4. Telemetría de Reposición / Forklift (Racks bajo stock mínimo o transferencias pendientes)
    const forkliftWorkloadRes = await index_js_1.db.query(`SELECT (
       SELECT COUNT(DISTINCT sb.id)
       FROM storage_bins sb
       LEFT JOIN storage_bin_stocks sbs ON sb.id = sbs.storage_bin_id
       WHERE sb.tenant_id = $1 AND sb.storage_type = 'RACK_PICKING' AND COALESCE(sbs.total_qty, 0) < sb.min_capacity_units
     ) as critical_bins,
     (
       SELECT COUNT(*)
       FROM work_orders
       WHERE tenant_id = $1 AND task_type = 'TRANSFER' AND status IN ('PENDING', 'IN_PROGRESS')
     ) as pending_transfers`, [tenantId]);
    const criticalBins = Number(forkliftWorkloadRes.rows[0]?.critical_bins || 0);
    const pendingTransfers = Number(forkliftWorkloadRes.rows[0]?.pending_transfers || 0);
    const totalForkliftTasks = criticalBins + pendingTransfers;
    const calcForkliftsReq = totalForkliftTasks > 0 ? Math.max(1, Math.ceil(totalForkliftTasks / 3)) : 0;
    // 5. Telemetría de Despacho / Checker (Órdenes terminadas pendientes de remito/bultos)
    const checkerWorkloadRes = await index_js_1.db.query(`SELECT COUNT(*) as pending_dispatch
     FROM work_orders
     WHERE tenant_id = $1 AND status = 'COMPLETED' AND dispatched_at IS NULL`, [tenantId]);
    const pendingDispatch = Number(checkerWorkloadRes.rows[0]?.pending_dispatch || 0);
    const calcCheckersReq = pendingDispatch > 0 ? Math.max(1, Math.ceil(pendingDispatch / 4)) : 0;
    // 6. Telemetría de Recepción / Inbound (Remitos de ingreso pendientes)
    const receivingWorkloadRes = await index_js_1.db.query(`SELECT COUNT(*) as pending_receiving
     FROM work_orders
     WHERE tenant_id = $1 AND task_type = 'RECEIVING' AND status IN ('PENDING', 'IN_PROGRESS')`, [tenantId]);
    const pendingReceiving = Number(receivingWorkloadRes.rows[0]?.pending_receiving || 0);
    const calcReceivingReq = pendingReceiving > 0 ? Math.max(1, Math.ceil(pendingReceiving / 2)) : 0;
    // Armar métricas estructuradas
    const metrics = {
        PICKER: {
            role: 'PICKER',
            name: 'Picking (Preparación)',
            activeStaff: staffByRole.PICKER.length,
            workloadMetric: 'Unidades Pendientes',
            workloadValue: pickingUnits,
            requiredStaff: calcPickersReq,
            status: staffByRole.PICKER.length > calcPickersReq ? 'SURPLUS' : staffByRole.PICKER.length < calcPickersReq ? 'DEFICIT' : 'OPTIMAL',
            difference: staffByRole.PICKER.length - calcPickersReq
        },
        FORKLIFT: {
            role: 'FORKLIFT',
            name: 'Autoelevador (Reposición)',
            activeStaff: staffByRole.FORKLIFT.length,
            workloadMetric: 'Tareas / Bines Críticos',
            workloadValue: totalForkliftTasks,
            requiredStaff: calcForkliftsReq,
            status: staffByRole.FORKLIFT.length > calcForkliftsReq ? 'SURPLUS' : staffByRole.FORKLIFT.length < calcForkliftsReq ? 'DEFICIT' : 'OPTIMAL',
            difference: staffByRole.FORKLIFT.length - calcForkliftsReq
        },
        CHECKER: {
            role: 'CHECKER',
            name: 'Control y Despacho',
            activeStaff: staffByRole.CHECKER.length,
            workloadMetric: 'Pedidos a Expedir',
            workloadValue: pendingDispatch,
            requiredStaff: calcCheckersReq,
            status: staffByRole.CHECKER.length > calcCheckersReq ? 'SURPLUS' : staffByRole.CHECKER.length < calcCheckersReq ? 'DEFICIT' : 'OPTIMAL',
            difference: staffByRole.CHECKER.length - calcCheckersReq
        },
        RECEIVING: {
            role: 'RECEIVING',
            name: 'Recepción (Dársenas)',
            activeStaff: staffByRole.RECEIVING.length,
            workloadMetric: 'Ingresos Pendientes',
            workloadValue: pendingReceiving,
            requiredStaff: calcReceivingReq,
            status: staffByRole.RECEIVING.length > calcReceivingReq ? 'SURPLUS' : staffByRole.RECEIVING.length < calcReceivingReq ? 'DEFICIT' : 'OPTIMAL',
            difference: staffByRole.RECEIVING.length - calcReceivingReq
        }
    };
    // 7. Lógica de Recomendación según la Matriz de Prioridades y Polifuncionalidad
    const recommendations = [];
    // CASO A: Picking tiene DÉFICIT y es la prioridad máxima
    if (metrics.PICKER.status === 'DEFICIT') {
        const deficitCount = Math.abs(metrics.PICKER.difference);
        // Buscar en otras áreas (que tengan sobrante o menor prioridad) colaboradores calificados para PICKER
        for (const [otherRole, staffList] of Object.entries(staffByRole)) {
            if (otherRole === 'PICKER')
                continue;
            for (const candidate of staffList) {
                if (recommendations.length >= deficitCount)
                    break;
                if (!candidate.auto_reassignment_enabled || candidate.active_order)
                    continue;
                if (candidate.qualified_roles.includes('PICKER')) {
                    recommendations.push({
                        userId: candidate.id,
                        username: candidate.username,
                        fullName: candidate.full_name,
                        currentRole: otherRole,
                        suggestedRole: 'PICKER',
                        reason: `Alta demanda en Picking (${pickingUnits} uds pendientes). El colaborador está calificado para reforzar la preparación.`,
                        priorityLevel: 1
                    });
                }
            }
        }
    }
    // CASO B: Picking está cubierto y tiene SOBRANTE (ej: se requieren 2 y hay 3)
    if (metrics.PICKER.status === 'SURPLUS') {
        const surplusCount = metrics.PICKER.difference;
        // Identificar pickeadores libres (sin orden en curso)
        const availablePickers = staffByRole.PICKER.filter(p => p.auto_reassignment_enabled && !p.active_order);
        // Iterar la lista de prioridades configurada por el supervisor para reasignar el sobrante
        for (const targetRole of priorityList) {
            if (targetRole === 'PICKER')
                continue;
            const targetMetric = metrics[targetRole];
            if (targetMetric && targetMetric.status === 'DEFICIT') {
                const needed = Math.abs(targetMetric.difference);
                for (let i = 0; i < Math.min(surplusCount, needed, availablePickers.length); i++) {
                    const candidate = availablePickers[i];
                    if (!candidate)
                        continue;
                    if (candidate.qualified_roles.includes(targetRole) && !recommendations.some(r => r.userId === candidate.id)) {
                        recommendations.push({
                            userId: candidate.id,
                            username: candidate.username,
                            fullName: candidate.full_name,
                            currentRole: 'PICKER',
                            suggestedRole: targetRole,
                            reason: `Picking cubierto (${metrics.PICKER.activeStaff} activos para ${metrics.PICKER.requiredStaff} requeridos). Sobrante redirigido a ${targetMetric.name} por déficit operativo (${targetMetric.workloadValue} ${targetMetric.workloadMetric}).`,
                            priorityLevel: priorityList.indexOf(targetRole) + 1
                        });
                    }
                }
            }
        }
    }
    return {
        mode,
        priorityList,
        productivityRate,
        metrics,
        recommendations
    };
}
/**
 * Disparador de evaluación al completar una tarea operativa
 */
async function evaluateWorkforceOnTaskCompletion(tenantId, completedUserId) {
    try {
        const diagnosis = await diagnoseWorkforce(tenantId);
        if (diagnosis.mode !== 'AUTONOMOUS')
            return;
        // Si está en modo autónomo y hay recomendaciones, aplicar la reasignación
        for (const rec of diagnosis.recommendations) {
            // Priorizar reasignar al usuario que acaba de terminar su tarea si está entre los recomendados
            if (!completedUserId || rec.userId === completedUserId || diagnosis.recommendations.length === 1) {
                await executeReassignment(tenantId, rec.userId, rec.suggestedRole, rec.reason, 'SYSTEM_TELEMETRY');
                break;
            }
        }
    }
    catch (err) {
        console.warn('Error en evaluateWorkforceOnTaskCompletion:', err);
    }
}
/**
 * Ejecutar reasignación con transacción y log de auditoría
 */
async function executeReassignment(tenantId, userId, newRole, reason, appliedBy) {
    return await (0, index_js_1.withTransaction)(async (tx) => {
        const curUserRes = await tx.query('SELECT role, qualified_roles FROM users WHERE id = $1 AND tenant_id = $2', [userId, tenantId]);
        if (curUserRes.rows.length === 0) {
            throw new Error('Colaborador no encontrado');
        }
        const previousRole = curUserRes.rows[0].role;
        const qualifiedRoles = (0, auth_routes_js_1.parsePostgresArray)(curUserRes.rows[0].qualified_roles);
        if (!qualifiedRoles.includes(newRole) && appliedBy !== 'SUPERVISOR_OVERRIDE') {
            throw new Error(`El colaborador no está calificado para la tarea "${newRole}".`);
        }
        // Actualizar rol
        await tx.query(`UPDATE users
       SET role = $1, last_reassigned_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND tenant_id = $3`, [newRole, userId, tenantId]);
        // Registrar en auditoría
        await tx.query(`INSERT INTO telemetry_reassignment_logs (tenant_id, user_id, previous_role, new_role, reason, applied_by)
       VALUES ($1, $2, $3, $4, $5, $6)`, [tenantId, userId, previousRole, newRole, reason, appliedBy]);
        return { userId, previousRole, newRole, reason };
    });
}
// =========================================================================
// RUTAS API DE TELEMETRÍA
// =========================================================================
// 1. Diagnóstico en vivo de dotación y recomendaciones
router.get('/workforce-diagnosis', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const diagnosis = await diagnoseWorkforce(tenantId);
        res.json(diagnosis);
    }
    catch (err) {
        console.error('Error en diagnóstico de telemetría:', err);
        res.status(500).json({ error: 'Error al calcular diagnóstico de dotación.' });
    }
});
// 2. Aplicar Reasignación Asistida o Manual
router.post('/apply-reassignment', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { userId, newRole, reason } = req.body;
    if (!userId || !newRole) {
        res.status(400).json({ error: 'Faltan parámetros: userId y newRole son requeridos.' });
        return;
    }
    try {
        const result = await executeReassignment(tenantId, userId, newRole, reason || 'Reasignación asistida por telemetría', req.user.username);
        res.json({
            success: true,
            message: `Colaborador reasignado con éxito a "${newRole}".`,
            result
        });
    }
    catch (err) {
        res.status(400).json({ error: err.message || 'Error al aplicar reasignación.' });
    }
});
// 3. Modificar Configuraciones de Telemetría y Prioridades de Empresa
router.patch('/settings', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { mode, priorityList, productivityRate } = req.body;
    try {
        const updates = [];
        const params = [];
        if (mode && ['MANUAL', 'ASSISTED', 'AUTONOMOUS'].includes(mode)) {
            params.push(mode);
            updates.push(`telemetry_reassignment_mode = $${params.length}`);
        }
        if (Array.isArray(priorityList) && priorityList.length > 0) {
            params.push(priorityList);
            updates.push(`telemetry_reassignment_priority = $${params.length}`);
        }
        if (productivityRate && Number(productivityRate) > 0) {
            params.push(Math.round(Number(productivityRate)));
            updates.push(`picking_productivity_units_per_hour = $${params.length}`);
        }
        if (updates.length === 0) {
            res.status(400).json({ error: 'No se enviaron parámetros válidos para actualizar.' });
            return;
        }
        params.push(tenantId);
        await index_js_1.db.query(`UPDATE tenants SET ${updates.join(', ')} WHERE id = $${params.length}`, params);
        res.json({
            success: true,
            message: 'Configuraciones de telemetría y prioridades actualizadas con éxito.'
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error al actualizar configuraciones de telemetría.' });
    }
});
// 4. Historial de Auditoría de Reasignaciones
router.get('/logs', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const result = await index_js_1.db.query(`SELECT trl.id, trl.user_id, trl.previous_role, trl.new_role, trl.reason, trl.applied_by, trl.created_at,
              u.username, u.full_name
       FROM telemetry_reassignment_logs trl
       JOIN users u ON trl.user_id = u.id
       WHERE trl.tenant_id = $1
       ORDER BY trl.created_at DESC
       LIMIT 50`, [tenantId]);
        res.json({ logs: result.rows });
    }
    catch (err) {
        res.status(500).json({ error: 'Error al consultar historial de telemetría.' });
    }
});
exports.default = router;
