"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const router = (0, express_1.Router)();
/**
 * GET /api/monitor/live
 * Consolida en tiempo real los KPIs y colas vivas de los 3 sectores operativos:
 *  1. Ingreso de Mercadería / Recepción (Camiones, demora de descarga, turnos pendientes hoy)
 *  2. Preparación de Pedidos (Embudo: Pendientes -> Pickeando -> Pickeados -> Confirmados -> Despachados + personal)
 *  3. Almacén & Autoelevadores (Pallets bajando, maquinistas trabajando, tareas pendientes, ocupación de racks)
 *
 * Accesible por: CENTRAL, SUPERADMIN, MONITOR, INVENTORY_LEAD
 */
router.get('/live', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'MONITOR', 'INVENTORY_LEAD', 'RECEIVING', 'GUARD']), async (req, res) => {
    try {
        let tenantId = req.user.tenantId;
        // Si es SUPERADMIN sin tenant asignado, permitir ?tenantId=... o tomar el primer tenant activo
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const qTenant = typeof req.query.tenantId === 'string' ? req.query.tenantId : null;
            if (qTenant) {
                tenantId = qTenant;
            }
            else {
                const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
                if (tFirst.rows.length > 0) {
                    tenantId = tFirst.rows[0].id;
                }
            }
        }
        if (!tenantId) {
            res.status(400).json({ error: 'No hay una empresa/planta vinculada a esta sesión.' });
            return;
        }
        const slaMinutesRaw = Number(req.query.slaMinutes);
        const slaMinutes = Number.isFinite(slaMinutesRaw) && slaMinutesRaw >= 5 && slaMinutesRaw <= 480 ? slaMinutesRaw : 45;
        // 0. Información del Tenant
        const tenantRes = await index_js_1.db.query('SELECT id, business_name, subdomain, plan_type FROM tenants WHERE id = $1', [tenantId]);
        const tenant = tenantRes.rows[0] || { business_name: 'Planta LogGame', subdomain: 'demo' };
        // 1. Personal del Tenant (presencia y estado en vivo)
        const usersRes = await index_js_1.db.query(`SELECT u.id, u.username, u.full_name, u.role, u.status, u.is_active,
              EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - u.last_activity_at))::int AS seconds_since_activity,
              (SELECT COUNT(*) FROM work_orders wo WHERE wo.assigned_user_id = u.id AND wo.status = 'IN_PROGRESS')::int AS active_orders
       FROM users u
       WHERE u.tenant_id = $1 AND u.is_active = true`, [tenantId]);
        const users = usersRes.rows;
        const isWorking = (u) => u.active_orders > 0 ||
            u.status === 'BUSY' ||
            (u.status === 'AVAILABLE' && u.seconds_since_activity !== null && u.seconds_since_activity < 180);
        const isOnline = (u) => u.active_orders > 0 ||
            u.status === 'BUSY' ||
            (u.seconds_since_activity !== null && u.seconds_since_activity < 300);
        const receivingUsers = users.filter(u => u.role === 'RECEIVING');
        const guardUsers = users.filter(u => u.role === 'GUARD');
        const pickerUsers = users.filter(u => u.role === 'PICKER');
        const checkerUsers = users.filter(u => u.role === 'CHECKER');
        const forkliftUsers = users.filter(u => u.role === 'FORKLIFT');
        const inventoryUsers = users.filter(u => u.role === 'INVENTORY_LEAD');
        // 2. Órdenes de trabajo del tenant
        const ordersRes = await index_js_1.db.query(`SELECT o.id, o.order_number, o.task_type, o.priority, o.status,
              o.assigned_user_id, o.packages_count, o.source_location, o.target_location,
              o.notes, o.created_at, o.started_at, o.completed_at, o.duration_seconds,
              o.dispatched_at, o.dispatch_remito_number, o.appointment_id,
              u.full_name AS assigned_user_name, u.username AS assigned_username,
              (SELECT COUNT(*) FROM order_lines ol WHERE ol.work_order_id = o.id)::int AS total_lines,
              (SELECT COUNT(*) FROM order_lines ol WHERE ol.work_order_id = o.id AND ol.status = 'COMPLETED')::int AS completed_lines,
              (SELECT COALESCE(SUM(ol.expected_qty), 0) FROM order_lines ol WHERE ol.work_order_id = o.id)::numeric AS total_qty,
              EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - COALESCE(o.started_at, o.created_at)))::int AS elapsed_seconds
       FROM work_orders o
       LEFT JOIN users u ON o.assigned_user_id = u.id
       WHERE o.tenant_id = $1
       ORDER BY o.created_at DESC
       LIMIT 300`, [tenantId]);
        const orders = ordersRes.rows;
        const nowMs = Date.now();
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const startOfTodayMs = startOfToday.getTime();
        const isToday = (dt) => {
            if (!dt)
                return false;
            const t = new Date(dt).getTime();
            return Number.isFinite(t) && t >= startOfTodayMs;
        };
        // 3. Turnos de Proveedores / Camiones de hoy (delivery_appointments + check-in de Portería)
        let appointmentsToday = [];
        try {
            const apptRes = await index_js_1.db.query(`SELECT da.id, da.appointment_number, da.purchase_order_number, da.scheduled_date,
                da.scheduled_time_slot, da.dock_number, da.status, da.driver_name,
                da.driver_phone, da.driver_dni, da.remito_number, da.pallets_count,
                da.docs_verified, da.arrived_at, da.called_at, da.called_dock,
                da.unloading_started_at, da.unloading_completed_at, da.driver_ack_at,
                da.supplier_name_manual,
                da.vehicle_plate, da.carrier_name, da.work_order_id, da.created_at,
                COALESCE(s.name, da.supplier_name_manual, da.carrier_name) AS supplier_name,
                wo.status AS wo_status, wo.started_at AS wo_started_at,
                wo.completed_at AS wo_completed_at, wo.duration_seconds AS wo_duration_seconds,
                wo.order_number AS wo_order_number
         FROM delivery_appointments da
         LEFT JOIN suppliers s ON da.supplier_id = s.id
         LEFT JOIN work_orders wo ON da.work_order_id = wo.id
         WHERE da.tenant_id = $1
           AND (da.scheduled_date = CURRENT_DATE OR da.status IN ('ARRIVED', 'CALLED', 'IN_PROGRESS'))
         ORDER BY COALESCE(da.arrived_at, da.created_at) ASC`, [tenantId]);
            appointmentsToday = apptRes.rows;
        }
        catch (e) {
            appointmentsToday = [];
        }
        // 4. Remitos de despacho emitidos
        let remitosTotal = 0;
        let remitosToday = 0;
        try {
            const remRes = await index_js_1.db.query(`SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS today
         FROM dispatch_remitos
         WHERE tenant_id = $1`, [tenantId]);
            if (remRes.rows.length > 0) {
                remitosTotal = Number(remRes.rows[0].total || 0);
                remitosToday = Number(remRes.rows[0].today || 0);
            }
        }
        catch (e) {
            // Fallback si la tabla aún no tiene registros
        }
        // 5. Ocupación de Almacén (storage_bins & storage_bin_stocks)
        let totalBins = 0;
        let occupiedBins = 0;
        let blockedBins = 0;
        let totalStockUnits = 0;
        try {
            const binRes = await index_js_1.db.query(`SELECT COUNT(*)::int AS total_bins,
                COUNT(*) FILTER (WHERE is_putaway_blocked = true OR is_picking_blocked = true)::int AS blocked_bins
         FROM storage_bins
         WHERE tenant_id = $1`, [tenantId]);
            const stockRes = await index_js_1.db.query(`SELECT COUNT(DISTINCT storage_bin_id)::int AS occupied_bins,
                COALESCE(SUM(total_qty), 0)::numeric AS total_units
         FROM storage_bin_stocks
         WHERE tenant_id = $1 AND total_qty > 0`, [tenantId]);
            if (binRes.rows.length > 0) {
                totalBins = Number(binRes.rows[0].total_bins || 0);
                blockedBins = Number(binRes.rows[0].blocked_bins || 0);
            }
            if (stockRes.rows.length > 0) {
                occupiedBins = Number(stockRes.rows[0].occupied_bins || 0);
                totalStockUnits = Math.round(Number(stockRes.rows[0].total_units || 0));
            }
        }
        catch (e) {
            // Silencioso si no hay bins
        }
        // =========================================================================
        // CONSOLIDACIÓN SECTOR 1: INGRESO DE MERCADERÍA / RECEPCIÓN
        // =========================================================================
        const receivingOrders = orders.filter(o => o.task_type === 'RECEIVING');
        const linkedWoIds = new Set(appointmentsToday.filter(a => a.work_order_id).map(a => a.work_order_id));
        const trucksList = [];
        // Calcular orden de fila en playa para camiones en ARRIVED
        const waitingAppts = appointmentsToday
            .filter(a => a.status === 'ARRIVED' && a.wo_status !== 'IN_PROGRESS' && a.wo_status !== 'COMPLETED')
            .sort((a, b) => new Date(a.arrived_at || a.created_at).getTime() - new Date(b.arrived_at || b.created_at).getTime());
        const queuePosMap = new Map();
        waitingAppts.forEach((a, i) => queuePosMap.set(a.id, i + 1));
        for (const a of appointmentsToday) {
            if (a.status === 'REJECTED' || a.status === 'CANCELLED')
                continue;
            let state = 'EXPECTED';
            let elapsedMinutes = 0;
            if (a.status === 'COMPLETED' || a.wo_status === 'COMPLETED') {
                state = 'COMPLETED';
                if (a.wo_duration_seconds) {
                    elapsedMinutes = Math.max(1, Math.round(Number(a.wo_duration_seconds) / 60));
                }
                else if (a.unloading_started_at && a.unloading_completed_at) {
                    elapsedMinutes = Math.max(1, Math.round((new Date(a.unloading_completed_at).getTime() - new Date(a.unloading_started_at).getTime()) / 60000));
                }
                else if (a.wo_started_at && a.wo_completed_at) {
                    elapsedMinutes = Math.max(1, Math.round((new Date(a.wo_completed_at).getTime() - new Date(a.wo_started_at).getTime()) / 60000));
                }
            }
            else if (a.wo_status === 'IN_PROGRESS' || a.status === 'IN_PROGRESS') {
                state = 'UNLOADING';
                const refTime = a.unloading_started_at || a.wo_started_at || a.arrived_at || a.created_at;
                elapsedMinutes = Math.max(1, Math.round((nowMs - new Date(refTime).getTime()) / 60000));
            }
            else if (a.status === 'CALLED') {
                state = 'CALLED';
                const refTime = a.arrived_at || a.called_at || a.created_at;
                elapsedMinutes = Math.max(1, Math.round((nowMs - new Date(refTime).getTime()) / 60000));
            }
            else if (a.status === 'ARRIVED' || a.wo_status === 'PENDING') {
                state = 'WAITING';
                const refTime = a.arrived_at || a.created_at;
                elapsedMinutes = Math.max(1, Math.round((nowMs - new Date(refTime).getTime()) / 60000));
            }
            else {
                state = 'EXPECTED';
                // Evaluar si ya se pasó de su franja horaria hoy
                const slotMatch = String(a.scheduled_time_slot || '').match(/(\d{1,2}):(\d{2})/);
                if (slotMatch) {
                    const slotDate = new Date();
                    slotDate.setHours(Number(slotMatch[1]), Number(slotMatch[2]), 0, 0);
                    if (nowMs > slotDate.getTime()) {
                        elapsedMinutes = Math.round((nowMs - slotDate.getTime()) / 60000);
                    }
                }
            }
            const isDelayed = (state === 'UNLOADING' || state === 'WAITING' || state === 'CALLED') && elapsedMinutes >= slaMinutes;
            trucksList.push({
                id: a.id,
                isAppointment: true,
                code: a.appointment_number || a.wo_order_number || 'TURNO',
                supplier: a.supplier_name || a.carrier_name || 'Proveedor Externo',
                carrier: a.carrier_name || 'Transporte Propio',
                plate: a.vehicle_plate || 'S/D',
                driver: a.driver_name || 'Chofer',
                driverPhone: a.driver_phone || null,
                remitoNumber: a.remito_number || null,
                palletsCount: Number(a.pallets_count || 0),
                docsVerified: Boolean(a.docs_verified),
                dock: a.called_dock || a.dock_number || 'MUELLE-IN-01',
                calledDock: a.called_dock || null,
                calledAt: a.called_at || null,
                driverAckAt: a.driver_ack_at || null,
                queuePosition: queuePosMap.get(a.id) || null,
                timeSlot: a.scheduled_time_slot || '--:--',
                state,
                elapsedMinutes,
                isDelayed
            });
        }
        // Sumar órdenes RECEIVING manuales (no vinculadas a turno) activas o de hoy
        for (const ro of receivingOrders) {
            if (linkedWoIds.has(ro.id))
                continue;
            if (ro.status === 'COMPLETED' && !isToday(ro.completed_at) && !isToday(ro.created_at))
                continue;
            let state = 'WAITING';
            let elapsedMinutes = 0;
            if (ro.status === 'COMPLETED') {
                state = 'COMPLETED';
                elapsedMinutes = ro.duration_seconds
                    ? Math.max(1, Math.round(Number(ro.duration_seconds) / 60))
                    : Math.max(1, Math.round(Math.max(60, Number(ro.elapsed_seconds || 60)) / 60));
            }
            else if (ro.status === 'IN_PROGRESS') {
                state = 'UNLOADING';
                elapsedMinutes = Math.max(1, Math.round(Number(ro.elapsed_seconds || 60) / 60));
            }
            else {
                state = 'WAITING';
                elapsedMinutes = Math.max(1, Math.round(Number(ro.elapsed_seconds || 60) / 60));
            }
            const isDelayed = (state === 'UNLOADING' || state === 'WAITING') && elapsedMinutes >= slaMinutes;
            trucksList.push({
                id: ro.id,
                code: ro.order_number,
                supplier: ro.notes || 'Ingreso Manual Planta',
                carrier: ro.assigned_user_name || 'Recepción Directa',
                plate: 'MANUAL',
                driver: ro.assigned_user_name || 'Sin asignar',
                dock: ro.target_location || ro.source_location || 'MUELLE-IN-01',
                timeSlot: new Date(ro.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }),
                state,
                elapsedMinutes,
                isDelayed
            });
        }
        const arrivedCount = trucksList.filter(t => t.state !== 'EXPECTED').length;
        const unloadingCount = trucksList.filter(t => t.state === 'UNLOADING').length;
        const calledCount = trucksList.filter(t => t.state === 'CALLED').length;
        const waitingCount = trucksList.filter(t => t.state === 'WAITING').length;
        const expectedNotArrivedCount = trucksList.filter(t => t.state === 'EXPECTED').length;
        const completedReceivingCount = trucksList.filter(t => t.state === 'COMPLETED').length;
        const delayedTrucksCount = trucksList.filter(t => t.isDelayed).length;
        const totalPalletsDeclared = trucksList.reduce((acc, t) => acc + Number(t.palletsCount || 0), 0);
        const timedTrucks = trucksList.filter(t => t.state !== 'EXPECTED' && t.elapsedMinutes > 0);
        const avgUnloadMinutes = timedTrucks.length > 0
            ? Math.round(timedTrucks.reduce((acc, t) => acc + t.elapsedMinutes, 0) / timedTrucks.length)
            : 0;
        const maxDelayMinutes = trucksList
            .filter(t => t.state === 'UNLOADING' || t.state === 'WAITING' || t.state === 'CALLED')
            .reduce((mx, t) => Math.max(mx, t.elapsedMinutes), 0);
        // =========================================================================
        // CONSOLIDACIÓN SECTOR 2: PREPARACIÓN DE PEDIDOS (PICKING & DESPACHO)
        // =========================================================================
        const pickingOrders = orders.filter(o => o.task_type === 'PICKING');
        const dispatchOrders = orders.filter(o => o.task_type === 'DISPATCH');
        const pendingPicking = pickingOrders.filter(o => o.status === 'PENDING' || o.status === 'PAUSED' || o.status === 'WITH_ISSUE');
        const pickingNow = pickingOrders.filter(o => o.status === 'IN_PROGRESS');
        const pickedReadyForCheck = pickingOrders.filter(o => o.status === 'COMPLETED' && !o.dispatched_at);
        const dispatchedPicking = pickingOrders.filter(o => o.status === 'COMPLETED' && Boolean(o.dispatched_at));
        const completedDispatchOrders = dispatchOrders.filter(o => o.status === 'COMPLETED');
        const pickedTotalCount = pickingOrders.filter(o => o.status === 'COMPLETED').length;
        const confirmedCount = Math.max(remitosTotal, dispatchedPicking.length + completedDispatchOrders.length);
        const dispatchedCount = dispatchedPicking.length + completedDispatchOrders.length;
        const completedPickDurations = pickingOrders
            .filter(o => o.status === 'COMPLETED' && Number(o.duration_seconds) > 0)
            .map(o => Number(o.duration_seconds));
        const avgPickMinutes = completedPickDurations.length > 0
            ? Math.round((completedPickDurations.reduce((a, b) => a + b, 0) / completedPickDurations.length) / 60 * 10) / 10
            : 0;
        const activePickers = pickerUsers.filter(isWorking).length;
        const activeCheckers = checkerUsers.filter(isWorking).length;
        const onlinePickers = pickerUsers.filter(isOnline).length;
        const onlineCheckers = checkerUsers.filter(isOnline).length;
        const pickingQueue = [...pickingNow, ...pendingPicking, ...pickedReadyForCheck.slice(0, 8)].slice(0, 25).map(o => ({
            id: o.id,
            orderNumber: o.order_number,
            priority: o.priority,
            status: o.status,
            stage: o.dispatched_at
                ? 'DISPATCHED'
                : o.status === 'COMPLETED'
                    ? 'PICKED_READY'
                    : o.status === 'IN_PROGRESS'
                        ? 'PICKING'
                        : 'PENDING',
            assignedUser: o.assigned_user_name || 'Sin asignar',
            completedLines: Number(o.completed_lines || 0),
            totalLines: Number(o.total_lines || 0),
            targetLocation: o.target_location || 'MUELLE-01',
            elapsedMinutes: Math.max(0, Math.round(Number(o.elapsed_seconds || 0) / 60))
        }));
        // =========================================================================
        // CONSOLIDACIÓN SECTOR 3: ALMACÉN & AUTOELEVADORES (MAQUINISTAS)
        // =========================================================================
        const transferOrders = orders.filter(o => o.task_type === 'TRANSFER');
        const inventoryOrders = orders.filter(o => o.task_type === 'INVENTORY');
        const transferPending = transferOrders.filter(o => o.status === 'PENDING' || o.status === 'PAUSED' || o.status === 'WITH_ISSUE');
        const transferInProgress = transferOrders.filter(o => o.status === 'IN_PROGRESS');
        const transferCompleted = transferOrders.filter(o => o.status === 'COMPLETED');
        const transferCompletedToday = transferCompleted.filter(o => isToday(o.completed_at) || isToday(o.created_at));
        const palletsMovingNow = transferInProgress.reduce((acc, o) => acc + Math.max(1, Number(o.total_lines || 1)), 0);
        const palletsPendingCount = transferPending.reduce((acc, o) => acc + Math.max(1, Number(o.total_lines || 1)), 0);
        const palletsCompletedToday = transferCompletedToday.reduce((acc, o) => acc + Math.max(1, Number(o.total_lines || 1)), 0);
        const activeForklifts = forkliftUsers.filter(isWorking).length;
        const onlineForklifts = forkliftUsers.filter(isOnline).length;
        const activeInventory = inventoryUsers.filter(isWorking).length;
        const onlineInventory = inventoryUsers.filter(isOnline).length;
        const activeGuards = guardUsers.filter(isWorking).length;
        const invPending = inventoryOrders.filter(o => o.status === 'PENDING' || o.status === 'PAUSED' || o.status === 'WITH_ISSUE');
        const invInProgress = inventoryOrders.filter(o => o.status === 'IN_PROGRESS');
        const invCompletedToday = inventoryOrders.filter(o => o.status === 'COMPLETED' && (isToday(o.completed_at) || isToday(o.created_at)));
        const inventoryQueue = [...invInProgress, ...invPending].slice(0, 15).map(o => ({
            id: o.id,
            orderNumber: o.order_number,
            priority: o.priority,
            status: o.status,
            assignedUser: o.assigned_user_name || 'Sin auditor asignado',
            locationsCount: Math.max(1, Number(o.total_lines || 1)),
            completedLines: Number(o.completed_lines || 0),
            notes: o.notes || 'Conteo cíclico / Auditoría',
            elapsedMinutes: Math.max(0, Math.round(Number(o.elapsed_seconds || 0) / 60))
        }));
        const warehouseQueue = [...transferInProgress, ...transferPending].slice(0, 20).map(o => ({
            id: o.id,
            orderNumber: o.order_number,
            priority: o.priority,
            status: o.status,
            assignedUser: o.assigned_user_name || 'En cola maquinista',
            palletsCount: Math.max(1, Number(o.total_lines || 1)),
            sourceLocation: o.source_location || 'ALTURA',
            targetLocation: o.target_location || 'PICKING',
            notes: o.notes || '',
            elapsedMinutes: Math.max(0, Math.round(Number(o.elapsed_seconds || 0) / 60))
        }));
        const activeReceivingWorkers = receivingUsers.filter(isWorking).length;
        const onlineReceivingWorkers = receivingUsers.filter(isOnline).length;
        const totalActivePersonnel = activeReceivingWorkers + activeGuards + activePickers + activeCheckers + activeForklifts + activeInventory;
        const totalOnlinePersonnel = onlineReceivingWorkers + activeGuards + onlinePickers + onlineCheckers + onlineForklifts + onlineInventory;
        let healthStatus = 'OPTIMAL';
        if (delayedTrucksCount > 0 || pendingPicking.length >= 15 || transferPending.length >= 10) {
            healthStatus = 'CRITICAL';
        }
        else if (waitingCount > 0 || pendingPicking.length >= 6 || transferPending.length >= 4 || invPending.length >= 4) {
            healthStatus = 'ATTENTION';
        }
        res.json({
            timestamp: new Date().toISOString(),
            tenant: {
                id: tenant.id,
                name: tenant.business_name,
                subdomain: tenant.subdomain
            },
            slaMinutes,
            summary: {
                healthStatus,
                totalActivePersonnel,
                totalOnlinePersonnel,
                totalPersonnelRegistered: users.filter(u => u.role !== 'MONITOR' && u.role !== 'CENTRAL').length,
                totalOrdersActive: pickingNow.length + transferInProgress.length + unloadingCount + invInProgress.length,
                totalOrdersPending: pendingPicking.length + transferPending.length + waitingCount + invPending.length
            },
            receiving: {
                arrivedToday: arrivedCount,
                unloadingNow: unloadingCount,
                calledNow: calledCount,
                waitingInYard: waitingCount,
                pendingArrivalToday: expectedNotArrivedCount,
                completedToday: completedReceivingCount,
                totalPalletsDeclared,
                avgUnloadMinutes,
                maxDelayMinutes,
                delayedTrucksCount,
                activeWorkers: activeReceivingWorkers,
                onlineWorkers: onlineReceivingWorkers,
                totalWorkers: receivingUsers.length,
                activeGuards,
                totalGuards: guardUsers.length,
                trucks: trucksList
            },
            pickingDispatch: {
                pending: pendingPicking.length,
                pickingNow: pickingNow.length,
                pickedReady: pickedReadyForCheck.length,
                pickedTotal: pickedTotalCount,
                confirmed: confirmedCount,
                dispatched: dispatchedCount,
                remitosToday,
                avgPickMinutes,
                activePickers,
                activeCheckers,
                activeWorkers: activePickers + activeCheckers,
                onlineWorkers: onlinePickers + onlineCheckers,
                totalWorkers: pickerUsers.length + checkerUsers.length,
                orders: pickingQueue
            },
            warehouse: {
                palletsMovingNow,
                palletsPending: palletsPendingCount,
                palletsCompletedToday,
                tasksInProgress: transferInProgress.length,
                tasksPending: transferPending.length,
                tasksCompletedTotal: transferCompleted.length,
                inventoryTasksPending: invPending.length,
                inventoryTasksInProgress: invInProgress.length,
                inventoryCompletedToday: invCompletedToday.length,
                activeInventoryWorkers: activeInventory,
                totalInventoryWorkers: inventoryUsers.length,
                inventoryTasks: inventoryQueue,
                activeWorkers: activeForklifts,
                onlineWorkers: onlineForklifts,
                totalWorkers: forkliftUsers.length,
                totalBins,
                occupiedBins,
                blockedBins,
                occupancyPct: totalBins > 0 ? Math.round((occupiedBins / totalBins) * 100) : 0,
                totalStockUnits,
                tasks: warehouseQueue
            }
        });
    }
    catch (error) {
        console.error('❌ Error en /api/monitor/live:', error);
        res.status(500).json({ error: 'Error obteniendo telemetría en vivo de la planta.' });
    }
});
exports.default = router;
