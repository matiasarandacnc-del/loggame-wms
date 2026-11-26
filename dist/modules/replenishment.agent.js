"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateParetoRotation = calculateParetoRotation;
exports.forceReplenishmentForOrder = forceReplenishmentForOrder;
exports.runAutonomousReplenishmentCycle = runAutonomousReplenishmentCycle;
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const telemetry_routes_js_1 = require("./telemetry.routes.js");
const router = (0, express_1.Router)();
/**
 * 1. Motor Central de Análisis Pareto 80/20 por Frecuencia de Aparición de SKUs en OTs.
 * Se enfoca en: "El 80% del esfuerzo operativo de picking pasa por el 20% de tus SKUs".
 * Ventana configurable de 1 a 6 meses (por defecto 3 meses).
 */
async function calculateParetoRotation(tenantId, windowMonths = 3, thresholdPct = 80.0) {
    // Asegurar rango válido de 1 a 6 meses (default 3)
    const safeMonths = Math.min(6, Math.max(1, Math.round(Number(windowMonths) || 3)));
    const safeThreshold = Number(thresholdPct) || 80.0;
    // 1. Obtener la frecuencia de aparición de cada SKU por OT en la ventana de tiempo
    const paretoQuery = `
    WITH sku_frequency AS (
      SELECT 
        ol.sku,
        COALESCE(MAX(ol.description), MAX(mp.description), ol.sku) AS description,
        COUNT(DISTINCT wo.id) AS ot_appearances,
        SUM(ol.expected_qty) AS total_units_requested
      FROM order_lines ol
      JOIN work_orders wo ON ol.work_order_id = wo.id
      LEFT JOIN master_products mp ON mp.sku = ol.sku AND mp.tenant_id = wo.tenant_id
      WHERE wo.tenant_id = $1 
        AND wo.task_type = 'PICKING'
        AND wo.created_at >= NOW() - ($2 || ' month')::INTERVAL
      GROUP BY ol.sku
    ),
    ranked AS (
      SELECT 
        sku,
        description,
        ot_appearances,
        total_units_requested,
        SUM(ot_appearances) OVER () AS total_effort_ot_lines,
        SUM(ot_appearances) OVER (ORDER BY ot_appearances DESC, total_units_requested DESC) * 100.0 / 
          NULLIF(SUM(ot_appearances) OVER (), 0) AS cumulative_pct
      FROM sku_frequency
    )
    SELECT 
      sku,
      description,
      ot_appearances,
      total_units_requested,
      COALESCE(cumulative_pct, 100.0) AS cumulative_pct
    FROM ranked
    ORDER BY ot_appearances DESC, total_units_requested DESC
  `;
    const paretoRes = await index_js_1.db.query(paretoQuery, [tenantId, safeMonths]);
    // Si no hay OTs en la ventana temporal, traer el catálogo o existencias para no quedar vacío
    let rawItems = paretoRes.rows;
    if (rawItems.length === 0) {
        // Fallback: Si no hay historial reciente en la ventana, consultar histórico general o catálogo
        const fallbackRes = await index_js_1.db.query(`SELECT 
         ol.sku,
         COALESCE(MAX(ol.description), ol.sku) AS description,
         COUNT(DISTINCT wo.id) AS ot_appearances,
         SUM(ol.expected_qty) AS total_units_requested,
         100.0 AS cumulative_pct
       FROM order_lines ol
       JOIN work_orders wo ON ol.work_order_id = wo.id
       WHERE wo.tenant_id = $1 AND wo.task_type = 'PICKING'
       GROUP BY ol.sku
       ORDER BY ot_appearances DESC
       LIMIT 50`, [tenantId]);
        rawItems = fallbackRes.rows;
    }
    // 2. Traer el stock actual en RACK_PICKING y RACK_STORAGE para cada SKU del tenant
    const stockRes = await index_js_1.db.query(`SELECT 
       sbs.sku,
       sb.storage_type,
       sb.location_code,
       sb.min_capacity_units,
       COALESCE(sbs.total_qty, 0) AS total_qty,
       COALESCE(sbs.reserved_qty, 0) AS reserved_qty
     FROM storage_bin_stocks sbs
     JOIN storage_bins sb ON sbs.storage_bin_id = sb.id
     WHERE sbs.tenant_id = $1`, [tenantId]);
    // 3. Traer órdenes de TRANSFER / REPOSICION pendientes por SKU para evitar duplicaciones
    const pendingTransfersRes = await index_js_1.db.query(`SELECT ol.sku, COUNT(DISTINCT wo.id) AS pending_transfers
     FROM work_orders wo
     JOIN order_lines ol ON wo.id = ol.work_order_id
     WHERE wo.tenant_id = $1 
       AND wo.task_type = 'TRANSFER'
       AND wo.status IN ('PENDING', 'IN_PROGRESS', 'AWAITING_LOCATION')
     GROUP BY ol.sku`, [tenantId]);
    const pendingTransfersMap = new Map();
    pendingTransfersRes.rows.forEach((r) => {
        pendingTransfersMap.set(r.sku, Number(r.pending_transfers || 0));
    });
    // Agrupar stocks por SKU
    const stockMap = new Map();
    for (const row of stockRes.rows) {
        const sku = row.sku;
        if (!stockMap.has(sku)) {
            stockMap.set(sku, {
                pickingStock: 0,
                pickingReserved: 0,
                pickingMinCapacity: 10,
                pickingBins: [],
                storageStock: 0,
                storageBins: []
            });
        }
        const entry = stockMap.get(sku);
        if (row.storage_type === 'RACK_PICKING') {
            entry.pickingStock += Number(row.total_qty || 0);
            entry.pickingReserved += Number(row.reserved_qty || 0);
            entry.pickingMinCapacity = Math.max(entry.pickingMinCapacity, Number(row.min_capacity_units || 10));
            if (!entry.pickingBins.includes(row.location_code)) {
                entry.pickingBins.push(row.location_code);
            }
        }
        else {
            entry.storageStock += Number(row.total_qty || 0);
            if (!entry.storageBins.includes(row.location_code)) {
                entry.storageBins.push(row.location_code);
            }
        }
    }
    let classACount = 0;
    let classBCount = 0;
    let classCCount = 0;
    let criticalReplenishmentCount = 0;
    let totalOtAppearances = 0;
    const items = rawItems.map((r) => {
        const otApps = Number(r.ot_appearances || 0);
        totalOtAppearances += otApps;
        const cumPct = Number(r.cumulative_pct || 0);
        let paretoClass = 'C';
        if (cumPct <= safeThreshold) {
            paretoClass = 'A';
            classACount++;
        }
        else if (cumPct <= 95.0) {
            paretoClass = 'B';
            classBCount++;
        }
        else {
            paretoClass = 'C';
            classCCount++;
        }
        const sInfo = stockMap.get(r.sku) || {
            pickingStock: 0,
            pickingReserved: 0,
            pickingMinCapacity: 10,
            pickingBins: [],
            storageStock: 0,
            storageBins: []
        };
        // Alerta de reposición: está por debajo de la capacidad mínima y hay stock en almacén alto
        const needsReplenishment = (sInfo.pickingStock - sInfo.pickingReserved) <= sInfo.pickingMinCapacity && sInfo.storageStock > 0;
        if (needsReplenishment) {
            criticalReplenishmentCount++;
        }
        return {
            sku: r.sku,
            description: r.description || r.sku,
            otAppearances: otApps,
            totalUnitsRequested: Number(r.total_units_requested || 0),
            cumulativePct: Math.round(cumPct * 100) / 100,
            paretoClass,
            pickingStock: sInfo.pickingStock,
            pickingReserved: sInfo.pickingReserved,
            pickingMinCapacity: sInfo.pickingMinCapacity,
            pickingBins: sInfo.pickingBins,
            storageStock: sInfo.storageStock,
            storageBins: sInfo.storageBins,
            needsReplenishment,
            pendingTransfersCount: pendingTransfersMap.get(r.sku) || 0
        };
    });
    return {
        windowMonths: safeMonths,
        thresholdPct: safeThreshold,
        totalSkus: items.length,
        classACount,
        classBCount,
        classCCount,
        totalOtAppearances,
        criticalReplenishmentCount,
        items
    };
}
/**
 * 2. MODO MANUAL: Forzar Reposición Preventiva a partir de una Orden de Trabajo (OT).
 * Chequea los SKUs requeridos por la OT en RACK_PICKING. Si hay faltante o stock crítico,
 * genera la OT de TRANSFER preventiva para el autoelevador antes de que el picker sufra quiebre.
 */
async function forceReplenishmentForOrder(tenantId, orderId, appliedBy = 'MANUAL_BUTTON') {
    return await (0, index_js_1.withTransaction)(async (tx) => {
        // 1. Obtener la orden de trabajo
        const orderRes = await tx.query(`SELECT id, order_number, task_type, status, notes
       FROM work_orders
       WHERE id = $1 AND tenant_id = $2`, [orderId, tenantId]);
        if (orderRes.rows.length === 0) {
            throw new Error('La orden de trabajo especificada no existe.');
        }
        const order = orderRes.rows[0];
        // 2. Obtener todas las líneas de la orden
        const linesRes = await tx.query(`SELECT id, sku, description, source_location, expected_qty, confirmed_qty
       FROM order_lines
       WHERE work_order_id = $1`, [orderId]);
        if (linesRes.rows.length === 0) {
            throw new Error('La orden no posee líneas de productos para evaluar reposición.');
        }
        const replenishmentActions = [];
        for (const line of linesRes.rows) {
            const sku = line.sku;
            const expectedQty = Number(line.expected_qty || 1);
            // A. Consultar stock disponible en la posición de picking de la línea
            const pickingBinRes = await tx.query(`SELECT sb.id as bin_id, sb.location_code, sb.min_capacity_units, sb.max_capacity_units,
                COALESCE(sbs.total_qty, 0) as total_qty,
                COALESCE(sbs.reserved_qty, 0) as reserved_qty
         FROM storage_bins sb
         LEFT JOIN storage_bin_stocks sbs ON sb.id = sbs.storage_bin_id AND sbs.sku = $2
         WHERE sb.tenant_id = $1 AND sb.location_code = $3 AND sb.storage_type = 'RACK_PICKING'
         LIMIT 1`, [tenantId, sku, line.source_location]);
            let pickingBin = pickingBinRes.rows[0];
            if (!pickingBin) {
                // Buscar cualquier bin de picking donde resida el SKU
                const altPickingRes = await tx.query(`SELECT sb.id as bin_id, sb.location_code, sb.min_capacity_units, sb.max_capacity_units,
                  COALESCE(sbs.total_qty, 0) as total_qty,
                  COALESCE(sbs.reserved_qty, 0) as reserved_qty
           FROM storage_bins sb
           JOIN storage_bin_stocks sbs ON sb.id = sbs.storage_bin_id
           WHERE sb.tenant_id = $1 AND sbs.sku = $2 AND sb.storage_type = 'RACK_PICKING'
           LIMIT 1`, [tenantId, sku]);
                pickingBin = altPickingRes.rows[0];
            }
            const availableInPicking = pickingBin ? Number(pickingBin.total_qty || 0) - Number(pickingBin.reserved_qty || 0) : 0;
            const minCapacity = pickingBin ? Number(pickingBin.min_capacity_units || 10) : 10;
            const maxCapacity = pickingBin ? Number(pickingBin.max_capacity_units || 100) : 100;
            const targetBinLocation = pickingBin ? pickingBin.location_code : line.source_location;
            // Evaluar necesidad de reposición: ¿Alcanza para la orden o deja el bin por debajo del mínimo de seguridad?
            const isDeficit = availableInPicking < expectedQty;
            const isCriticallyLow = (availableInPicking - expectedQty) < minCapacity;
            if (isDeficit || isCriticallyLow) {
                // B. Buscar stock en Racks Altos / Almacenamiento (RACK_STORAGE)
                const storageStockRes = await tx.query(`SELECT sb.id as bin_id, sb.location_code, sbs.batch_number, sbs.pallet_id,
                  COALESCE(sbs.total_qty, 0) - COALESCE(sbs.reserved_qty, 0) as available_storage_qty
           FROM storage_bins sb
           JOIN storage_bin_stocks sbs ON sb.id = sbs.storage_bin_id
           WHERE sb.tenant_id = $1 
             AND sbs.sku = $2 
             AND sb.storage_type = 'RACK_STORAGE'
             AND (sbs.total_qty - sbs.reserved_qty) > 0
           ORDER BY sbs.last_movement_at ASC
           LIMIT 1`, [tenantId, sku]);
                const storageCandidate = storageStockRes.rows[0];
                const shortUnique = Math.random().toString(36).substring(2, 6).toUpperCase();
                const repOrderNumber = `REP-${order.order_number}-${shortUnique}`;
                let transferQty = 0;
                let sourceLocation = '';
                let targetLocation = targetBinLocation;
                let transferStatus = 'PENDING';
                let notes = '';
                if (storageCandidate) {
                    sourceLocation = storageCandidate.location_code;
                    // Reponer la diferencia para llenar la capacidad máxima del bin o al menos cubrir el pedido con margen
                    const neededToFill = Math.max(expectedQty, maxCapacity - availableInPicking);
                    transferQty = Math.min(Number(storageCandidate.available_storage_qty), neededToFill);
                    notes = `Reposición forzada preventiva por OT #${order.order_number}. Traslado de pallet de ${sourceLocation} a picking ${targetLocation}.`;
                }
                else {
                    // No hay stock detectado en rack alto: se crea en AWAITING_LOCATION para que el supervisor intervenga
                    sourceLocation = 'PULMON-GENERAL';
                    transferQty = expectedQty;
                    transferStatus = 'AWAITING_LOCATION';
                    notes = `⚠️ ALERTA: Reposición requerida por OT #${order.order_number} para SKU ${sku}. Stock en rack alto no identificado. Requiere asignación de coordenada de reserva.`;
                }
                // C. Crear la Orden de Trabajo de Traslado (TRANSFER) para el Autoelevador
                const newOrderRes = await tx.query(`INSERT INTO work_orders (
             tenant_id, order_number, task_type, priority, status,
             source_location, target_location, notes, parent_order_id,
             total_items_count, distinct_locations_count
           )
           VALUES ($1, $2, 'TRANSFER', 'HIGH', $3, $4, $5, $6, $7, $8, 1)
           RETURNING id, order_number, status`, [
                    tenantId,
                    repOrderNumber,
                    transferStatus,
                    sourceLocation,
                    targetLocation,
                    notes,
                    orderId,
                    transferQty
                ]);
                const createdOrder = newOrderRes.rows[0];
                // D. Insertar la línea de la orden de reposición
                await tx.query(`INSERT INTO order_lines (
             work_order_id, sku, description, source_location, target_location,
             expected_qty, confirmed_qty, status, pallet_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, 0, 'PENDING', $7)`, [
                    createdOrder.id,
                    sku,
                    line.description || sku,
                    sourceLocation,
                    targetLocation,
                    transferQty,
                    storageCandidate?.pallet_id || null
                ]);
                // E. Registrar log de auditoría
                await tx.query(`INSERT INTO replenishment_audit_logs (
             tenant_id, trigger_type, source_order_id, source_order_number,
             created_transfer_order_id, created_transfer_order_number, sku,
             requested_qty, source_bin, target_bin, details
           )
           VALUES ($1, 'FORCED_BY_OT', $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
                    tenantId,
                    orderId,
                    order.order_number,
                    createdOrder.id,
                    createdOrder.order_number,
                    sku,
                    transferQty,
                    sourceLocation,
                    targetLocation,
                    JSON.stringify({
                        availableInPicking,
                        expectedQty,
                        appliedBy,
                        timestamp: new Date().toISOString()
                    })
                ]);
                replenishmentActions.push({
                    sku,
                    description: line.description || sku,
                    sourceLocation,
                    targetLocation,
                    transferQty,
                    orderNumber: createdOrder.order_number,
                    status: createdOrder.status,
                    reason: isDeficit ? `Déficit directo (Picking: ${availableInPicking} vs Requerido: ${expectedQty})` : 'Preventiva por umbral de seguridad bajo'
                });
            }
        }
        return {
            orderId,
            orderNumber: order.order_number,
            evaluatedLinesCount: linesRes.rows.length,
            replenishmentsCreatedCount: replenishmentActions.length,
            actions: replenishmentActions
        };
    });
}
/**
 * 3. MODO AUTÓNOMO: Ciclo Periódico de Reposición Preventiva basada en Pareto 80/20.
 * Clasifica los SKUs por frecuencia de aparición en OTs de los últimos N meses (1 a 6).
 * Para los SKUs Clase A que tengan stock de picking <= min_capacity_units, genera
 * órdenes de TRANSFER automáticas antes de que ocurra cualquier quiebre.
 */
async function runAutonomousReplenishmentCycle(tenantId, customMonths, appliedBy = 'AUTONOMOUS_AGENT') {
    // 1. Obtener ventana de meses configurada en el tenant si no viene explícita
    let windowMonths = customMonths;
    if (!windowMonths) {
        const tenantRes = await index_js_1.db.query(`SELECT replenishment_pareto_window_months, replenishment_pareto_threshold_pct
       FROM tenants WHERE id = $1`, [tenantId]);
        windowMonths = Number(tenantRes.rows[0]?.replenishment_pareto_window_months || 3);
    }
    // 2. Calcular Pareto de rotación por frecuencia de OTs
    const pareto = await calculateParetoRotation(tenantId, windowMonths);
    const classAItems = pareto.items.filter(item => item.paretoClass === 'A');
    const triggeredReplenishments = [];
    for (const item of classAItems) {
        // Si ya tiene órdenes de transferencia pendientes, saltar para no saturar al autoelevador
        if (item.pendingTransfersCount > 0)
            continue;
        // Si tiene stock en picking suficiente por encima del mínimo, no requiere reposición preventiva ahora
        if ((item.pickingStock - item.pickingReserved) > item.pickingMinCapacity)
            continue;
        // Si no tiene stock disponible en rack alto, no podemos generar la transferencia automática completa
        if (item.storageStock <= 0)
            continue;
        // Buscar el pallet disponible más antiguo (FIFO) en RACK_STORAGE
        const storageRes = await index_js_1.db.query(`SELECT sb.id as bin_id, sb.location_code, sbs.batch_number, sbs.pallet_id,
              COALESCE(sbs.total_qty, 0) - COALESCE(sbs.reserved_qty, 0) as available_qty
       FROM storage_bins sb
       JOIN storage_bin_stocks sbs ON sb.id = sbs.storage_bin_id
       WHERE sb.tenant_id = $1 
         AND sbs.sku = $2 
         AND sb.storage_type = 'RACK_STORAGE'
         AND (sbs.total_qty - sbs.reserved_qty) > 0
       ORDER BY sbs.last_movement_at ASC
       LIMIT 1`, [tenantId, item.sku]);
        const candidate = storageRes.rows[0];
        if (!candidate)
            continue;
        const targetBin = item.pickingBins[0] || '01-01-01';
        const sourceBin = candidate.location_code;
        const transferQty = Number(candidate.available_qty || 10);
        const shortCode = Math.random().toString(36).substring(2, 6).toUpperCase();
        const repOrderNumber = `REP-PARETO-${item.sku}-${shortCode}`;
        // Crear la orden de transferencia
        await (0, index_js_1.withTransaction)(async (tx) => {
            const insOrder = await tx.query(`INSERT INTO work_orders (
           tenant_id, order_number, task_type, priority, status,
           source_location, target_location, notes,
           total_items_count, distinct_locations_count
         )
         VALUES ($1, $2, 'TRANSFER', 'HIGH', 'PENDING', $3, $4, $5, $6, 1)
         RETURNING id, order_number`, [
                tenantId,
                repOrderNumber,
                sourceBin,
                targetBin,
                `Reposición preventiva autónoma por Pareto 80/20 (SKU Clase A con ${item.otAppearances} apariciones en OTs en los últimos ${pareto.windowMonths} meses).`,
                transferQty
            ]);
            const createdWo = insOrder.rows[0];
            await tx.query(`INSERT INTO order_lines (
           work_order_id, sku, description, source_location, target_location,
           expected_qty, confirmed_qty, status, pallet_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, 0, 'PENDING', $7)`, [
                createdWo.id,
                item.sku,
                item.description,
                sourceBin,
                targetBin,
                transferQty,
                candidate.pallet_id || null
            ]);
            await tx.query(`INSERT INTO replenishment_audit_logs (
           tenant_id, trigger_type, created_transfer_order_id, created_transfer_order_number,
           sku, requested_qty, source_bin, target_bin, pareto_class, ot_frequency_in_window, details
         )
         VALUES ($1, 'AUTONOMOUS_PARETO', $2, $3, $4, $5, $6, $7, 'A', $8, $9)`, [
                tenantId,
                createdWo.id,
                createdWo.order_number,
                item.sku,
                transferQty,
                sourceBin,
                targetBin,
                item.otAppearances,
                JSON.stringify({
                    windowMonths: pareto.windowMonths,
                    pickingStock: item.pickingStock,
                    minCapacity: item.pickingMinCapacity,
                    storageAvailable: item.storageStock,
                    appliedBy
                })
            ]);
            triggeredReplenishments.push({
                sku: item.sku,
                description: item.description,
                orderNumber: createdWo.order_number,
                sourceBin,
                targetBin,
                transferQty,
                otAppearances: item.otAppearances
            });
        });
    }
    // Si se crearon órdenes, disparar evaluación de dotación para verificar si se requieren más autoelevadores
    if (triggeredReplenishments.length > 0) {
        try {
            await (0, telemetry_routes_js_1.evaluateWorkforceOnTaskCompletion)(tenantId);
        }
        catch (telemetryErr) {
            console.warn('Advertencia al sincronizar telemetría tras ciclo de reposición:', telemetryErr);
        }
    }
    return {
        windowMonths: pareto.windowMonths,
        totalClassASkus: classAItems.length,
        replenishmentsGenerated: triggeredReplenishments.length,
        actions: triggeredReplenishments
    };
}
// =========================================================================
// RUTAS API DEL AGENTE DE REPOSICIÓN INTELIGENTE
// =========================================================================
// 1. Obtener Análisis Pareto 80/20 con ventana dinámica de 1 a 6 meses
router.get('/pareto', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const months = Number(req.query.months) || 3;
    try {
        const analysis = await calculateParetoRotation(tenantId, months);
        res.json(analysis);
    }
    catch (err) {
        console.error('Error al calcular análisis Pareto de rotación:', err);
        res.status(500).json({ error: 'Error al calcular análisis Pareto de rotación.' });
    }
});
// 2. Obtener configuraciones de reposición del tenant
router.get('/settings', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const tenantRes = await index_js_1.db.query(`SELECT replenishment_mode, replenishment_pareto_window_months, replenishment_pareto_threshold_pct,
              telemetry_reassignment_mode
       FROM tenants WHERE id = $1`, [tenantId]);
        const row = tenantRes.rows[0] || {};
        res.json({
            replenishmentMode: row.replenishment_mode || 'MANUAL',
            windowMonths: Number(row.replenishment_pareto_window_months || 3),
            thresholdPct: Number(row.replenishment_pareto_threshold_pct || 80.0),
            telemetryMode: row.telemetry_reassignment_mode || 'MANUAL'
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error al consultar configuraciones de reposición.' });
    }
});
// 3. Modificar configuraciones (Modo Manual vs Autónomo, ventana de 1 a 6 meses)
router.patch('/settings', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { mode, windowMonths, thresholdPct } = req.body;
    try {
        const updates = [];
        const params = [];
        if (mode && ['MANUAL', 'AUTONOMOUS'].includes(mode)) {
            params.push(mode);
            updates.push(`replenishment_mode = $${params.length}`);
        }
        if (windowMonths) {
            const safeMonths = Math.min(6, Math.max(1, Math.round(Number(windowMonths))));
            params.push(safeMonths);
            updates.push(`replenishment_pareto_window_months = $${params.length}`);
        }
        if (thresholdPct && Number(thresholdPct) > 0 && Number(thresholdPct) <= 100) {
            params.push(Number(thresholdPct));
            updates.push(`replenishment_pareto_threshold_pct = $${params.length}`);
        }
        if (updates.length === 0) {
            res.status(400).json({ error: 'No se enviaron campos válidos para actualizar.' });
            return;
        }
        params.push(tenantId);
        await index_js_1.db.query(`UPDATE tenants SET ${updates.join(', ')} WHERE id = $${params.length}`, params);
        // Si se pasa a modo AUTÓNOMO, ejecutar un primer ciclo de reposición preventiva de inmediato
        if (mode === 'AUTONOMOUS') {
            runAutonomousReplenishmentCycle(tenantId, windowMonths, 'MODE_SWITCH_AUTONOMOUS').catch(e => console.warn('Error en ciclo inicial de reposición autónoma:', e));
        }
        res.json({
            success: true,
            message: 'Configuración de reposición y Pareto actualizada con éxito.'
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error al actualizar configuración de reposición.' });
    }
});
// 4. BOTÓN MANUAL / FORZADO POR OT: Evaluar y forzar reposición preventiva a partir de una OT
router.post('/force-by-order/:orderId', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const rawOrderId = req.params.orderId;
    const orderId = Array.isArray(rawOrderId) ? rawOrderId[0] : rawOrderId;
    try {
        const result = await forceReplenishmentForOrder(tenantId, orderId, req.user.username || 'SUPERVISOR');
        // Disparar recálculo de telemetría de dotación para actualizar carga de Autoelevadores
        const workforceDiagnosis = await (0, telemetry_routes_js_1.diagnoseWorkforce)(tenantId);
        res.json({
            success: true,
            message: result.replenishmentsCreatedCount > 0
                ? `Se generaron ${result.replenishmentsCreatedCount} órdenes de reposición preventiva para la OT #${result.orderNumber}.`
                : `Los SKUs de la OT #${result.orderNumber} cuentan con stock suficiente en picking. No se requirieron traslados de urgencia.`,
            result,
            workforceDiagnosis
        });
    }
    catch (err) {
        console.error('Error al forzar reposición por OT:', err);
        res.status(400).json({ error: err.message || 'Error al procesar reposición para la orden.' });
    }
});
// 5. Ejecutar ciclo autónomo de reposición a demanda
router.post('/run-cycle', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const months = req.body.months ? Number(req.body.months) : undefined;
    try {
        const result = await runAutonomousReplenishmentCycle(tenantId, months, req.user.username || 'MANUAL_TRIGGER');
        const workforceDiagnosis = await (0, telemetry_routes_js_1.diagnoseWorkforce)(tenantId);
        res.json({
            success: true,
            message: result.replenishmentsGenerated > 0
                ? `Ciclo completado: se generaron ${result.replenishmentsGenerated} órdenes de reposición preventiva para SKUs Clase A.`
                : `Ciclo completado: todos los SKUs de alta rotación (Clase A) tienen stock seguro en picking.`,
            result,
            workforceDiagnosis
        });
    }
    catch (err) {
        console.error('Error al ejecutar ciclo de reposición:', err);
        res.status(500).json({ error: 'Error al ejecutar ciclo de reposición.' });
    }
});
// 6. Consultar auditoría de reposiciones generadas
router.get('/logs', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const resLogs = await index_js_1.db.query(`SELECT ral.id, ral.trigger_type, ral.source_order_number, ral.created_transfer_order_number,
              ral.sku, ral.requested_qty, ral.source_bin, ral.target_bin, ral.pareto_class,
              ral.ot_frequency_in_window, ral.created_at, ral.details
       FROM replenishment_audit_logs ral
       WHERE ral.tenant_id = $1
       ORDER BY ral.created_at DESC
       LIMIT 50`, [tenantId]);
        res.json({ logs: resLogs.rows });
    }
    catch (err) {
        res.status(500).json({ error: 'Error al consultar logs de reposición.' });
    }
});
exports.default = router;
