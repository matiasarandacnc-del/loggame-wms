"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const XLSX = __importStar(require("xlsx"));
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const quotaGuard_js_1 = require("../middleware/quotaGuard.js");
const telemetry_routes_js_1 = require("./telemetry.routes.js");
const gamification_service_js_1 = require("./gamification.service.js");
const router = (0, express_1.Router)();
const upload = (0, multer_1.default)({ storage: multer_1.default.memoryStorage() });
// 0. Resetear datos del Tenant Demo para nuevas pruebas limpias
router.post('/reset-demo', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        // 1. Eliminar órdenes existentes del tenant
        await index_js_1.db.query('DELETE FROM work_orders WHERE tenant_id = $1', [tenantId]);
        // 2. Resetear contador diario de hoy a 0
        await index_js_1.db.query(`INSERT INTO daily_order_counters (tenant_id, order_date, orders_created)
       VALUES ($1, CURRENT_DATE, 0)
       ON CONFLICT (tenant_id, order_date)
       DO UPDATE SET orders_created = 0`, [tenantId]);
        // 3. Dejar los usuarios en AVAILABLE
        await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE tenant_id = $1', [tenantId]);
        res.json({ message: '✅ Base de órdenes y cupo diario reseteados a 0/5 para pruebas.' });
    }
    catch (error) {
        console.error('Error al resetear demo:', error);
        res.status(500).json({ error: 'Error al resetear datos.' });
    }
});
// 1. Listar Órdenes con filtros y soporte por ROL operativo
router.get('/', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const userRole = req.user.role;
    const { status, taskType, assignedToMe, filterByMyRole } = req.query;
    try {
        let query = `
      SELECT o.id, o.order_number, o.task_type, o.priority, o.status, o.packages_count,
             o.source_location, o.target_location, o.notes, o.created_at, o.started_at, o.completed_at,
             o.duration_seconds, o.total_items_count, o.distinct_locations_count,
             u.id as assigned_user_id, u.full_name as assigned_user_name, u.role as assigned_user_role,
             (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id) as total_lines,
             (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id AND status = 'COMPLETED') as completed_lines,
             (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id AND (status = 'SHORTAGE' OR discrepancy_qty > 0)) as lines_with_shortage,
             (SELECT COALESCE(SUM(discrepancy_qty), 0) FROM order_lines WHERE work_order_id = o.id) as total_discrepancy_qty
      FROM work_orders o
      LEFT JOIN users u ON o.assigned_user_id = u.id
      WHERE o.tenant_id = $1
    `;
        const params = [tenantId];
        if (assignedToMe === 'true') {
            params.push(req.user.id);
            query += ` AND o.assigned_user_id = $${params.length}`;
            if (status) {
                params.push(status);
                query += ` AND o.status = $${params.length}`;
            }
        }
        else if (filterByMyRole === 'true' && userRole === 'CHECKER') {
            // El controlador de despacho atiende órdenes directas de DISPATCH y órdenes de PICKING listas para despacho
            params.push(req.user.id);
            query += ` AND ((o.task_type = 'DISPATCH' AND o.status = 'PENDING' AND (o.assigned_user_id IS NULL OR o.assigned_user_id = $${params.length})) OR (o.task_type = 'PICKING' AND o.status = 'COMPLETED' AND o.dispatched_at IS NULL))`;
        }
        else {
            if (status) {
                params.push(status);
                query += ` AND o.status = $${params.length}`;
            }
            if (taskType) {
                params.push(taskType);
                query += ` AND o.task_type = $${params.length}`;
            }
            if (filterByMyRole === 'true') {
                if (userRole === 'FORKLIFT') {
                    params.push('TRANSFER');
                    query += ` AND o.task_type = $${params.length}`;
                }
                else if (userRole === 'PICKER') {
                    params.push('PICKING');
                    query += ` AND o.task_type = $${params.length}`;
                }
                else if (userRole === 'INVENTORY_LEAD') {
                    params.push('INVENTORY');
                    query += ` AND o.task_type = $${params.length}`;
                }
                else if (userRole === 'RECEIVING') {
                    params.push('RECEIVING');
                    query += ` AND o.task_type = $${params.length}`;
                }
                // El operario ve: 1) Tareas asignadas directamente a él por el Jefe, o 2) Tareas de su rol libres sin asignar
                params.push(req.user.id);
                query += ` AND (o.assigned_user_id = $${params.length} OR o.assigned_user_id IS NULL)`;
            }
            else if (status === 'PENDING') {
                if (userRole !== 'CENTRAL' && userRole !== 'SUPERADMIN') {
                    query += ` AND o.assigned_user_id IS NULL`;
                }
            }
        }
        // Priorizar siempre las tareas expresamente asignadas al usuario actual
        params.push(req.user.id);
        const userIdParamIdx = params.length;
        query += ` ORDER BY CASE WHEN o.assigned_user_id = $${userIdParamIdx} THEN 0 ELSE 1 END, CASE o.priority WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END, o.created_at DESC`;
        const result = await index_js_1.db.query(query, params);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error listando órdenes:', error);
        res.status(500).json({ error: 'Error obteniendo órdenes.' });
    }
});
// 2. Detalle de una Orden con sus Líneas (Con protección de exclusión para que no se espíen ni pisen)
router.get('/:id', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const userRole = req.user.role;
    const userId = req.user.id;
    const { id } = req.params;
    try {
        const orderRes = await index_js_1.db.query(`SELECT o.*, u.full_name as assigned_user_name, u.role as assigned_user_role
       FROM work_orders o
       LEFT JOIN users u ON o.assigned_user_id = u.id
       WHERE (o.id::text = $1 OR o.order_number = $1) AND o.tenant_id = $2`, [id, tenantId]);
        if (orderRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const order = orderRes.rows[0];
        // Protección estricta: Si es un operario (que no sea Central, Superadmin ni Checker auditando despacho)
        // y la orden ya pertenece a otro, no se le permite ver la pantalla de ejecución
        if (userRole !== 'CENTRAL' && userRole !== 'SUPERADMIN' && userRole !== 'CHECKER') {
            if (order.assigned_user_id && order.assigned_user_id !== userId) {
                res.status(403).json({
                    error: `Esta orden ya está siendo ejecutada por ${order.assigned_user_name || 'otro compañero'}.`,
                    isLockedByOther: true,
                    assignedTo: order.assigned_user_name
                });
                return;
            }
        }
        const linesRes = await index_js_1.db.query(`SELECT l.*, COALESCE(sb.picking_sort_order, 9999) as picking_sort_order,
              sb.aisle_tag_code, sb.aisle_tag_image, sb.aisle_tag_name
       FROM order_lines l
       LEFT JOIN storage_bins sb ON l.source_location = sb.location_code AND sb.tenant_id = (SELECT tenant_id FROM work_orders WHERE id = l.work_order_id)
       WHERE l.work_order_id = $1
       ORDER BY COALESCE(sb.picking_sort_order, 9999) ASC, l.source_location ASC, l.sku ASC, l.created_at ASC`, [order.id]);
        // Obtener Unidades de Carga (Handling Units) con sus ítems asignados
        const huRes = await index_js_1.db.query(`SELECT hu.*,
              (SELECT json_agg(json_build_object('id', ol.id, 'sku', ol.sku, 'description', ol.description, 'confirmed_qty', ol.confirmed_qty, 'source_location', ol.source_location))
               FROM order_lines ol WHERE ol.handling_unit_id = hu.id) as items
       FROM handling_units hu
       WHERE hu.work_order_id = $1
       ORDER BY hu.sequence_number ASC`, [order.id]);
        // Obtener Remito Digital si ya fue despachado
        const remitoRes = await index_js_1.db.query(`SELECT dr.*, u.full_name as dispatched_by_user_name 
       FROM dispatch_remitos dr
       LEFT JOIN users u ON u.id = dr.created_by_user_id
       WHERE dr.work_order_id = $1
       ORDER BY dr.created_at DESC LIMIT 1`, [order.id]);
        res.json({
            ...order,
            lines: linesRes.rows,
            handling_units: huRes.rows,
            dispatch_remito: remitoRes.rows[0] || null
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener orden.' });
    }
});
// 3. Crear Orden Manual (Permitido para Central y Control de Ingreso)
router.post('/', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'RECEIVING']), quotaGuard_js_1.checkDailyQuota, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { orderNumber, taskType, priority, notes, assignedUserId, lines, supplierId, appointmentId, pickingStrategy } = req.body;
    if (!orderNumber || !taskType || !Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'Faltan campos obligatorios: número de orden, tipo y al menos 1 línea con ubicación de origen.' });
        return;
    }
    try {
        // Si la orden es de PICKING, validar que las ubicaciones origen no estén excluidas de armar OT
        if (taskType === 'PICKING') {
            const sourceLocs = lines.map((l) => String(l.sourceLocation || '').trim().toUpperCase()).filter(Boolean);
            if (sourceLocs.length > 0) {
                const excludedBinsRes = await index_js_1.db.query(`SELECT location_code FROM storage_bins 
           WHERE tenant_id = $1 AND location_code = ANY($2::text[]) AND exclude_from_picking_ot = true`, [tenantId, sourceLocs]);
                if (excludedBinsRes.rows.length > 0) {
                    const badLocs = excludedBinsRes.rows.map((r) => r.location_code).join(', ');
                    res.status(400).json({
                        error: `No se puede generar la OT de Picking: La(s) ubicación(es) [${badLocs}] están marcadas como "Excluidas de Picking" (solo reserva / almacenamiento).`
                    });
                    return;
                }
            }
        }
        const strat = pickingStrategy ? String(pickingStrategy).toUpperCase() : 'FIFO';
        const initialStatus = assignedUserId ? 'IN_PROGRESS' : 'PENDING';
        const newOrder = await (0, index_js_1.withTransaction)(async (tx) => {
            const orderRes = await tx.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes, assigned_user_id, status, supplier_id, appointment_id, picking_strategy)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, order_number, task_type, status, picking_strategy`, [
                tenantId,
                String(orderNumber).trim(),
                taskType,
                priority || 'NORMAL',
                notes || '',
                assignedUserId || null,
                initialStatus,
                supplierId || null,
                appointmentId || null,
                strat
            ]);
            const createdOrder = orderRes.rows[0];
            if (assignedUserId) {
                await tx.query('UPDATE users SET status = \'BUSY\' WHERE id = $1', [assignedUserId]);
            }
            for (const line of lines) {
                let resolvedSourceLocation = line.sourceLocation;
                let resolvedBatch = line.batchNumber || null;
                let resolvedExpiry = line.expiryDate || null;
                let resolvedStrategy = line.pickingStrategy || null;
                if (taskType === 'PICKING' && line.sku) {
                    const prodRes = await tx.query(`SELECT description, picking_strategy, has_expiration_date, batch_management_required, preferred_storage_type, preferred_bin_code
             FROM master_products WHERE tenant_id = $1 AND UPPER(sku) = $2 LIMIT 1`, [tenantId, String(line.sku).trim().toUpperCase()]);
                    const prod = prodRes.rows[0];
                    if (prod) {
                        if (!line.description) {
                            line.description = prod.description;
                        }
                        resolvedStrategy = prod.picking_strategy || strat || 'FIFO';
                    }
                    else {
                        resolvedStrategy = strat || 'FIFO';
                    }
                    // Resolver ubicación y lote óptimo según estrategia del material
                    if (!resolvedSourceLocation || resolvedSourceLocation === '01-01-01' || resolvedSourceLocation === 'AUTO') {
                        let stockSql = `
              SELECT s.batch_number, s.expiry_date, b.location_code
              FROM storage_bin_stocks s
              JOIN storage_bins b ON s.storage_bin_id = b.id
              WHERE s.tenant_id = $1 AND UPPER(s.sku) = $2 AND s.total_qty > 0 AND b.is_picking_blocked = false
            `;
                        if (resolvedStrategy === 'FEFO') {
                            // FEFO: Prioridad absoluta al lote que expira primero
                            stockSql += ` ORDER BY CASE WHEN s.expiry_date IS NOT NULL THEN s.expiry_date ELSE '9999-12-31'::date END ASC, s.total_qty DESC LIMIT 1`;
                        }
                        else if (resolvedStrategy === 'LOCATION_OPTIMAL') {
                            stockSql += ` ORDER BY b.picking_sort_order ASC, b.location_code ASC, s.last_movement_at ASC LIMIT 1`;
                        }
                        else if (resolvedStrategy === 'LIFO') {
                            stockSql += ` ORDER BY s.last_movement_at DESC LIMIT 1`;
                        }
                        else {
                            // FIFO por defecto
                            stockSql += ` ORDER BY s.last_movement_at ASC, b.picking_sort_order ASC, b.location_code ASC LIMIT 1`;
                        }
                        const stockCandidate = await tx.query(stockSql, [tenantId, String(line.sku).trim().toUpperCase()]);
                        if (stockCandidate.rows.length > 0) {
                            const bestStock = stockCandidate.rows[0];
                            resolvedSourceLocation = bestStock.location_code;
                            resolvedBatch = bestStock.batch_number;
                            resolvedExpiry = bestStock.expiry_date;
                        }
                        else if (prod && prod.preferred_bin_code) {
                            resolvedSourceLocation = prod.preferred_bin_code;
                        }
                    }
                }
                await tx.query(`INSERT INTO order_lines 
           (work_order_id, sku, description, pallet_id, source_location, target_location, expected_qty, supplier_part_number, batch_number, expiry_date, picking_strategy)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [
                    createdOrder.id,
                    line.sku || '',
                    line.description || '',
                    line.palletId || null,
                    resolvedSourceLocation || '01-01-01',
                    line.targetLocation || null,
                    Number(line.expectedQty) || 1,
                    line.supplierPartNumber || null,
                    resolvedBatch,
                    resolvedExpiry,
                    resolvedStrategy
                ]);
            }
            return createdOrder;
        });
        await (0, quotaGuard_js_1.incrementDailyOrderCount)(tenantId, 1);
        res.status(201).json({
            message: 'Orden creada exitosamente.',
            order: newOrder,
            linesCount: lines.length
        });
    }
    catch (error) {
        if (error.code === '23505') {
            res.status(409).json({ error: `La orden ${orderNumber} ya existe en su empresa.` });
            return;
        }
        console.error('Error creando orden:', error);
        res.status(500).json({ error: 'Error interno al registrar la orden.' });
    }
});
// 4. Batch Input UNIVERSAL (Acepta Excel / CSV con cabecera O formato posicional crudo como 55555,PICKING,01-01-01,,30225,galletitas,5)
router.post('/upload-batch', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL']), upload.single('file'), async (req, res) => {
    const tenantId = req.user.tenantId;
    if (!req.file) {
        res.status(400).json({ error: 'Debe adjuntar un archivo Excel (.xlsx) o CSV.' });
        return;
    }
    try {
        let rawRows = [];
        // Si es un CSV de texto plano con comas o punto y coma
        const fileContent = req.file.buffer.toString('utf8');
        const isPlainText = !req.file.originalname.endsWith('.xlsx') && !req.file.originalname.endsWith('.xls');
        if (isPlainText && (fileContent.includes(',') || fileContent.includes(';'))) {
            const delimiter = fileContent.includes(';') ? ';' : ',';
            const lines = fileContent.split(/\r?\n/).filter(l => l.trim().length > 0);
            rawRows = lines.map(line => line.split(delimiter).map(cell => cell.trim()));
        }
        else {
            // Usar SheetJS en modo array de arrays { header: 1 }
            const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
            const firstSheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[firstSheetName];
            rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
        }
        if (rawRows.length === 0) {
            res.status(400).json({ error: 'El archivo está vacío.' });
            return;
        }
        // Detectar si la primera fila es encabezado
        const firstRowStr = (rawRows[0] || []).join(' ').toLowerCase();
        const hasHeader = firstRowStr.includes('orden') || firstRowStr.includes('order') || firstRowStr.includes('sku') || firstRowStr.includes('ubicacion');
        const dataRows = hasHeader ? rawRows.slice(1) : rawRows;
        // Agrupar filas por numero_orden
        const ordersMap = new Map();
        for (const row of dataRows) {
            if (!Array.isArray(row) || row.length === 0 || !row[0])
                continue;
            // Estructura posicional universal:
            // col 0: numero_orden (ej: 55555)
            // col 1: tipo_tarea (ej: PICKING, TRANSFER, INVENTORY)
            // col 2: ubicacion_origen (ej: 01-01-01)
            // col 3: ubicacion_destino (opcional)
            // col 4: sku (ej: 30225)
            // col 5: descripcion (ej: galletitas)
            // col 6: cantidad (ej: 5)
            // col 7: pallet_id (opcional)
            const orderNum = String(row[0] || '').trim();
            let taskType = String(row[1] || 'PICKING').trim().toUpperCase();
            if (!['PICKING', 'TRANSFER', 'INVENTORY', 'DISPATCH'].includes(taskType)) {
                taskType = 'PICKING';
            }
            const sourceLoc = String(row[2] || '01-01-01').trim();
            const targetLoc = row[3] ? String(row[3]).trim() : null;
            const sku = String(row[4] || '').trim();
            const description = String(row[5] || '').trim();
            const qty = Number(row[6] || 1);
            const palletId = row[7] ? String(row[7]).trim() : null;
            if (!orderNum)
                continue;
            if (!ordersMap.has(orderNum)) {
                ordersMap.set(orderNum, {
                    taskType,
                    priority: 'NORMAL',
                    lines: []
                });
            }
            ordersMap.get(orderNum).lines.push({
                sku,
                description,
                palletId,
                sourceLocation: sourceLoc,
                targetLocation: targetLoc,
                expectedQty: qty
            });
        }
        const uniqueOrdersCount = ordersMap.size;
        if (uniqueOrdersCount === 0) {
            res.status(400).json({ error: 'No se encontraron filas con número de orden válido.' });
            return;
        }
        // Verificar cuota
        const tenantRes = await index_js_1.db.query('SELECT daily_order_limit, plan_type FROM tenants WHERE id = $1', [tenantId]);
        const { daily_order_limit, plan_type } = tenantRes.rows[0];
        const counterRes = await index_js_1.db.query('SELECT orders_created FROM daily_order_counters WHERE tenant_id = $1 AND order_date = CURRENT_DATE', [tenantId]);
        const usedToday = counterRes.rows.length > 0 ? counterRes.rows[0].orders_created : 0;
        if (usedToday + uniqueOrdersCount > daily_order_limit) {
            res.status(403).json({
                error: `Excede el cupo diario disponible (${usedToday}/${daily_order_limit} usadas hoy). El archivo tiene ${uniqueOrdersCount} órdenes. Solicite ampliar el cupo en el Superadmin o resetee las pruebas.`,
                currentUsage: usedToday,
                maxLimit: daily_order_limit,
                attemptedNewOrders: uniqueOrdersCount
            });
            return;
        }
        let importedOrders = 0;
        let importedLines = 0;
        for (const [orderNumber, data] of ordersMap.entries()) {
            try {
                const orderRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes)
           VALUES ($1, $2, $3, $4, 'Importado vía Carga Masiva CSV/Excel')
           RETURNING id`, [tenantId, orderNumber, data.taskType, data.priority]);
                const orderId = orderRes.rows[0].id;
                for (const line of data.lines) {
                    await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, pallet_id, source_location, target_location, expected_qty)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`, [orderId, line.sku, line.description, line.palletId, line.sourceLocation, line.targetLocation, line.expectedQty]);
                    importedLines++;
                }
                importedOrders++;
            }
            catch (err) {
                console.warn(`Orden ${orderNumber} ya existía o tuvo error. Omitiendo.`);
            }
        }
        if (importedOrders > 0) {
            await (0, quotaGuard_js_1.incrementDailyOrderCount)(tenantId, importedOrders);
        }
        res.json({
            message: `¡Carga exitosa! Se importaron ${importedOrders} órdenes y ${importedLines} líneas de trabajo.`,
            ordersImported: importedOrders,
            linesImported: importedLines
        });
    }
    catch (error) {
        console.error('Error procesando archivo:', error);
        res.status(500).json({ error: 'Error procesando el archivo: ' + error.message });
    }
});
// 5. Asignar / Tomar / Liberar Orden (Jefatura de Operaciones o Autotoma de Operario)
router.post('/:id/assign', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const rawUserId = req.body?.userId;
    try {
        const isSupervisor = req.user.role === 'CENTRAL' || req.user.role === 'SUPERADMIN';
        const isUnassign = rawUserId === 'UNASSIGN' || rawUserId === null || rawUserId === '';
        // 1. Caso Liberar / Desasignar (Acción de Jefatura de Operaciones)
        if (isUnassign) {
            if (!isSupervisor) {
                res.status(403).json({ error: 'Solo la Jefatura de Operaciones puede liberar o desasignar órdenes.' });
                return;
            }
            const unassignRes = await index_js_1.db.query(`UPDATE work_orders
         SET assigned_user_id = NULL,
             status = 'PENDING',
             started_at = NULL
         WHERE id = $1 AND tenant_id = $2
         RETURNING id, order_number`, [id, tenantId]);
            if (unassignRes.rows.length === 0) {
                res.status(404).json({ error: 'Orden no encontrada.' });
                return;
            }
            res.json({ message: 'Orden liberada y devuelta a estado PENDIENTE.', order: unassignRes.rows[0] });
            return;
        }
        const targetUserId = rawUserId || req.user.id;
        // Verificar que el colaborador exista en este almacén
        const targetUserRes = await index_js_1.db.query(`SELECT id, full_name, role FROM users WHERE id = $1 AND tenant_id = $2`, [targetUserId, tenantId]);
        if (targetUserRes.rows.length === 0) {
            res.status(404).json({ error: 'El colaborador seleccionado no existe en este almacén.' });
            return;
        }
        const targetUser = targetUserRes.rows[0];
        // 2. Si la acción la ejecuta la Jefatura de Operaciones (Supervisor / Central)
        // El jefe tiene potestad plena de asignar o reasignar la orden a cualquier operario
        if (isSupervisor) {
            const updateRes = await index_js_1.db.query(`UPDATE work_orders 
         SET assigned_user_id = $1, 
             status = CASE WHEN status = 'PENDING' THEN 'PENDING' ELSE status END
         WHERE id = $2 AND tenant_id = $3
         RETURNING id, order_number, status, assigned_user_id`, [targetUserId, id, tenantId]);
            if (updateRes.rows.length === 0) {
                res.status(404).json({ error: 'Orden no encontrada.' });
                return;
            }
            await index_js_1.db.query(`UPDATE users SET status = 'BUSY' WHERE id = $1`, [targetUserId]);
            res.json({
                message: `Orden #${updateRes.rows[0].order_number} asignada exitosamente a ${targetUser.full_name} (${targetUser.role}).`,
                order: updateRes.rows[0]
            });
            return;
        }
        // 3. Si un operario toma la orden por sí mismo (bloqueo atómico)
        const updateRes = await index_js_1.db.query(`UPDATE work_orders 
       SET assigned_user_id = $1, 
           status = 'IN_PROGRESS',
           started_at = COALESCE(started_at, CURRENT_TIMESTAMP)
       WHERE id = $2 AND tenant_id = $3 AND (assigned_user_id IS NULL OR assigned_user_id = $1)
       RETURNING id, order_number`, [targetUserId, id, tenantId]);
        if (updateRes.rows.length === 0) {
            res.status(409).json({ error: 'Esta tarea acaba de ser tomada o asignada a otro operario.' });
            return;
        }
        await index_js_1.db.query('UPDATE users SET status = \'BUSY\' WHERE id = $1', [targetUserId]);
        res.json({ message: 'Orden tomada y cronómetro de esfuerzo iniciado.', order: updateRes.rows[0] });
    }
    catch (error) {
        console.error('Error al asignar orden:', error);
        res.status(500).json({ error: 'Error al procesar la asignación de la orden.' });
    }
});
// 5.1 Definir Coordenada de Origen para Reposiciones Pendientes (Jefe de Operaciones o API externa)
router.patch('/:id/set-source-location', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { sourceLocation, palletId, assignedUserId, replenishQty } = req.body;
    if (!sourceLocation) {
        res.status(400).json({ error: 'Debe indicar la coordenada física de origen (ej: PAS-04-RACK-10-N3).' });
        return;
    }
    try {
        const qtyVal = Number(replenishQty);
        const hasCustomQty = !isNaN(qtyVal) && qtyVal > 0;
        // 1. Actualizar líneas de la orden (origen, pallet y cantidad si se amplió)
        if (hasCustomQty) {
            await index_js_1.db.query(`UPDATE order_lines 
         SET source_location = $1, 
             pallet_id = COALESCE($2, pallet_id), 
             expected_qty = $3,
             notes = 'Coordenada y cantidad de reposición autorizadas por Jefe de Operaciones'
         WHERE work_order_id = $4`, [sourceLocation.trim().toUpperCase(), palletId ? palletId.trim() : null, qtyVal, id]);
        }
        else {
            await index_js_1.db.query(`UPDATE order_lines 
         SET source_location = $1, 
             pallet_id = COALESCE($2, pallet_id), 
             notes = 'Coordenada autorizada por Jefe de Operaciones'
         WHERE work_order_id = $3`, [sourceLocation.trim().toUpperCase(), palletId ? palletId.trim() : null, id]);
        }
        // 2. Liberar orden para el autoelevador (pasa a PENDING o IN_PROGRESS si se asignó operario)
        const newStatus = assignedUserId ? 'IN_PROGRESS' : 'PENDING';
        const qtyNote = hasCustomQty ? ` | Cantidad a reponer: ${qtyVal} UN` : '';
        const noteAppend = ` [Ubicación origen fijada por Central: ${sourceLocation.trim().toUpperCase()}${qtyNote}]`;
        await index_js_1.db.query(`UPDATE work_orders 
       SET status = $1, source_location = $2, assigned_user_id = $3,
           notes = COALESCE(notes, '') || $4
       WHERE id = $5 AND tenant_id = $6`, [newStatus, sourceLocation.trim().toUpperCase(), assignedUserId || null, noteAppend, id, tenantId]);
        if (assignedUserId) {
            await index_js_1.db.query('UPDATE users SET status = \'BUSY\' WHERE id = $1', [assignedUserId]);
        }
        res.json({
            message: 'Coordenada de reposición asignada con éxito. La tarea ya está visible para el autoelevador.',
            status: newStatus,
            sourceLocation,
            replenishQty: hasCustomQty ? qtyVal : undefined
        });
    }
    catch (error) {
        console.error('Error fijando ubicación de reposición:', error);
        res.status(500).json({ error: 'Error al asignar coordenada de reposición.' });
    }
});
// 5.2 Derivar Quiebre Total a Auditoría de Inventario (Si el Jefe verifica que no hay más stock en reserva)
router.post('/:id/escalate-to-inventory', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { reason } = req.body;
    try {
        // 1. Obtener la orden de reposición y sus líneas
        const repRes = await index_js_1.db.query(`SELECT o.*, l.sku, l.description, l.source_location, l.target_location, l.expected_qty
       FROM work_orders o
       LEFT JOIN order_lines l ON l.work_order_id = o.id
       WHERE o.id = $1 AND o.tenant_id = $2`, [id, tenantId]);
        if (repRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const repOrder = repRes.rows[0];
        // Cancelar la orden de reposición
        await index_js_1.db.query(`UPDATE work_orders 
       SET status = 'CANCELLED', notes = COALESCE(notes, '') || ' [CANCELADA: Sin stock en depósito para reponer. Derivado a auditoría]'
       WHERE id = $1`, [id]);
        // 2. Crear la orden de auditoría de inventario para el Líder de Inventario
        const invRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes, parent_order_id)
       VALUES ($1, $2, 'INVENTORY', 'HIGH', 'PENDING', $3, $4)
       RETURNING id, order_number`, [
            tenantId,
            `INV-AUDIT-${repOrder.target_location || 'DEP'}-${Date.now().toString().slice(-4)}`,
            `Auditoría requerida por Jefe de Operaciones: Stock en quiebre total sin reserva en almacén para SKU ${repOrder.sku || 'N/A'}. Motivo: ${reason || 'Verificación en depósito sin stock'}`,
            repOrder.parent_order_id || repOrder.id
        ]);
        const invOrder = invRes.rows[0];
        await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, expected_qty, notes)
       VALUES ($1, $2, $3, $4, $5, 'Conteo físico exhaustivo por quiebre general de stock')`, [invOrder.id, repOrder.sku, repOrder.description, repOrder.target_location || 'ZONA-PICKING', repOrder.expected_qty || 0]);
        res.json({
            message: 'Reposición cancelada por quiebre total. Se generó la orden de auditoría de inventario con éxito.',
            inventoryOrderNumber: invOrder.order_number
        });
    }
    catch (error) {
        console.error('Error derivando a inventario:', error);
        res.status(500).json({ error: 'Error derivando a auditoría de inventario.' });
    }
});
// 6. Confirmar Línea de Trabajo
router.post('/lines/:lineId/confirm', auth_js_1.authMiddleware, async (req, res) => {
    const { lineId } = req.params;
    const { confirmedQty, scannedLocation, scannedTargetLocation, scannedPallet, step, packagesCount } = req.body;
    try {
        const lineRes = await index_js_1.db.query(`SELECT l.*, o.tenant_id, o.task_type, o.order_number, o.parent_order_id, t.settings
       FROM order_lines l
       JOIN work_orders o ON l.work_order_id = o.id
       JOIN tenants t ON o.tenant_id = t.id
       WHERE l.id = $1`, [lineId]);
        if (lineRes.rows.length === 0) {
            res.status(404).json({ error: 'Línea de orden no encontrada.' });
            return;
        }
        const line = lineRes.rows[0];
        const settings = line.settings || {};
        if (line.task_type === 'TRANSFER') {
            if (step === 'OUT') {
                if (settings.require_location_scan) {
                    if (!scannedLocation || scannedLocation.trim().toUpperCase() !== line.source_location.trim().toUpperCase()) {
                        res.status(400).json({
                            error: `[RETIRO / OUT] Ubicación incorrecta. Escanee origen: ${line.source_location}.`
                        });
                        return;
                    }
                }
                await index_js_1.db.query(`UPDATE order_lines SET status = 'IN_TRANSIT', notes = 'Pallet retirado de origen, en traslado' WHERE id = $1`, [lineId]);
                res.json({ message: 'Retiro (OUT) confirmado.', nextStep: 'IN' });
                return;
            }
            if (step === 'IN') {
                if (settings.require_location_scan && line.target_location) {
                    if (!scannedTargetLocation || scannedTargetLocation.trim().toUpperCase() !== line.target_location.trim().toUpperCase()) {
                        res.status(400).json({
                            error: `[ENTREGA / IN] Ubicación incorrecta. Escanee destino: ${line.target_location}.`
                        });
                        return;
                    }
                }
                await index_js_1.db.query(`UPDATE order_lines SET confirmed_qty = expected_qty, status = 'COMPLETED', notes = 'Pallet ubicado en destino' WHERE id = $1`, [lineId]);
                // Completar la orden de traslado de autoelevador
                await index_js_1.db.query(`UPDATE work_orders SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE id = $1`, [line.work_order_id]);
                // REACTIVAR LA ORDEN DE PICKING ORIGEN:
                // 1. Obtener la orden de picking padre
                const repOrderRes = await index_js_1.db.query(`SELECT parent_order_id, tenant_id FROM work_orders WHERE id = $1`, [line.work_order_id]);
                let parentOrderId = repOrderRes.rows[0]?.parent_order_id;
                if (!parentOrderId && line.order_number.startsWith('REP-')) {
                    const rawParentNum = line.order_number.replace('REP-', '').split('-')[0];
                    const findParent = await index_js_1.db.query(`SELECT id FROM work_orders WHERE order_number LIKE $1 AND tenant_id = $2 LIMIT 1`, [`%${rawParentNum}%`, line.tenant_id]);
                    if (findParent.rows.length > 0)
                        parentOrderId = findParent.rows[0].id;
                }
                let parentDestination = 'Zona de Despacho';
                if (parentOrderId) {
                    // Obtener destino donde el primer pickeador dejó el pedido (ej: MUELLE-01)
                    const parentOrderData = await index_js_1.db.query(`SELECT order_number, target_location FROM work_orders WHERE id = $1`, [parentOrderId]);
                    if (parentOrderData.rows.length > 0) {
                        const pData = parentOrderData.rows[0];
                        parentDestination = pData.target_location || 'Zona de Despacho';
                        // Reactivar líneas que tenían faltante (SHORTAGE) con la cantidad exacta pendiente
                        await index_js_1.db.query(`UPDATE order_lines 
               SET expected_qty = discrepancy_qty, 
                   confirmed_qty = 0, 
                   discrepancy_qty = 0, 
                   status = 'PENDING', 
                   notes = 'Saldo faltante listo tras reposición en rack'
               WHERE work_order_id = $1 AND status = 'SHORTAGE'`, [parentOrderId]);
                        // Reactivar orden de picking: Pasa a PENDING (disponible para cualquier pickeador), Prioridad HIGH
                        await index_js_1.db.query(`UPDATE work_orders 
               SET status = 'PENDING', 
                   assigned_user_id = NULL, 
                   priority = 'HIGH', 
                   notes = notes || ' [MERCADERÍA REAPROVISIONADA: Llevar saldo faltante a destino inicial: ' || $1 || ']'
               WHERE id = $2`, [parentDestination, parentOrderId]);
                    }
                }
                res.json({
                    message: `Entrega (IN) confirmada. Se reactivó la orden de picking de origen para que cualquier pickeador recolecte el faltante y lo consolide en ${parentDestination}.`,
                    nextStep: 'FINISHED',
                    reactivatedParentOrder: parentOrderId,
                    destination: parentDestination
                });
                return;
            }
        }
        if (settings.require_location_scan) {
            if (!scannedLocation || scannedLocation.trim().toUpperCase() !== line.source_location.trim().toUpperCase()) {
                res.status(400).json({
                    error: `Ubicación física incorrecta. Escanee rack: ${line.source_location}.`
                });
                return;
            }
        }
        const validQty = Number(confirmedQty ?? line.expected_qty);
        // ========================================================================
        // VALIDACIÓN DE STOCK EN POSICIÓN Y CONTROL DE STOCK NEGATIVO (WMS)
        // ========================================================================
        let targetBinId = null;
        let stockRecords = [];
        let totalStockAvailable = 0;
        if (line.task_type === 'PICKING' && validQty > 0) {
            const allowNegativeStock = Boolean(settings.allow_negative_stock);
            // Buscar si la ubicación existe en el maestro de ubicaciones
            const binRes = await index_js_1.db.query(`SELECT id, location_code FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = UPPER($2)`, [line.tenant_id, String(line.source_location || '').trim()]);
            if (binRes.rows.length > 0) {
                targetBinId = binRes.rows[0].id;
                const stocksRes = await index_js_1.db.query(`SELECT id, sku, batch_number, total_qty, reserved_qty 
           FROM storage_bin_stocks 
           WHERE storage_bin_id = $1 AND UPPER(sku) = UPPER($2)
           ORDER BY total_qty DESC`, [targetBinId, String(line.sku || '').trim()]);
                stockRecords = stocksRes.rows;
                totalStockAvailable = stockRecords.reduce((acc, row) => acc + Number(row.total_qty || 0), 0);
            }
            // Si no tiene la tilde activada para permitir stock negativo y no hay stock suficiente:
            if (!allowNegativeStock && totalStockAvailable < validQty) {
                res.status(400).json({
                    error: `No permite stock negativo: La ubicación ${line.source_location} cuenta con ${totalStockAvailable} UN de ${line.sku} (se intentó pickear ${validQty} UN). Para habilitar esta operación sin existencias, active "Permitir Stock Negativo" en Reglas Operativas.`,
                    allowNegativeStock: false,
                    currentStock: totalStockAvailable,
                    attemptedQty: validQty
                });
                return;
            }
        }
        const discrepancy = Number(line.expected_qty) - validQty;
        const isShortageInPicking = line.task_type === 'PICKING' && discrepancy > 0;
        const finalLineStatus = isShortageInPicking ? 'SHORTAGE' : 'COMPLETED';
        const finalNote = isShortageInPicking ? `Faltante de ${discrepancy} UN reportado en confirmación` : line.notes;
        await index_js_1.db.query(`UPDATE order_lines 
       SET confirmed_qty = $1, discrepancy_qty = $2, status = $3, notes = $4
       WHERE id = $5`, [validQty, discrepancy, finalLineStatus, finalNote, lineId]);
        // Descontar stock del Módulo WMS y registrar en Kardex si es PICKING
        if (line.task_type === 'PICKING' && validQty > 0 && targetBinId) {
            const allowNegativeStock = Boolean(settings.allow_negative_stock);
            let remainingToDeduct = validQty;
            if (stockRecords.length > 0) {
                for (let i = 0; i < stockRecords.length; i++) {
                    if (remainingToDeduct <= 0)
                        break;
                    const sRec = stockRecords[i];
                    const currentQty = Number(sRec.total_qty);
                    const isLast = (i === stockRecords.length - 1);
                    const deduct = (!allowNegativeStock || !isLast)
                        ? Math.min(currentQty, remainingToDeduct)
                        : remainingToDeduct;
                    const newQty = currentQty - deduct;
                    await index_js_1.db.query(`UPDATE storage_bin_stocks 
             SET total_qty = $1, last_movement_at = CURRENT_TIMESTAMP 
             WHERE id = $2`, [newQty, sRec.id]);
                    await index_js_1.db.query(`INSERT INTO stock_kardex_movements (
              tenant_id, movement_type, sku, source_bin_code, target_bin_code, batch_number, quantity, user_id, reference_order_id, notes
            ) VALUES ($1, 'PICKING_CONFIRM', $2, $3, $4, $5, $6, $7, $8, $9)`, [
                        line.tenant_id,
                        line.sku,
                        line.source_location,
                        line.target_location || 'EXPEDICION',
                        sRec.batch_number || null,
                        -deduct,
                        req.user.id,
                        line.work_order_id,
                        `Confirmación Picking Orden #${line.order_number}`
                    ]);
                    remainingToDeduct -= deduct;
                }
            }
            else if (allowNegativeStock) {
                // No había registro previo pero está habilitado el stock negativo: crear registro con saldo negativo
                await index_js_1.db.query(`INSERT INTO storage_bin_stocks (
            tenant_id, storage_bin_id, sku, description, total_qty, reserved_qty
          ) VALUES ($1, $2, $3, $4, $5, 0)`, [line.tenant_id, targetBinId, line.sku, line.description || line.sku, -validQty]);
                await index_js_1.db.query(`INSERT INTO stock_kardex_movements (
            tenant_id, movement_type, sku, source_bin_code, target_bin_code, quantity, user_id, reference_order_id, notes
          ) VALUES ($1, 'PICKING_CONFIRM', $2, $3, $4, $5, $6, $7, $8)`, [
                    line.tenant_id,
                    line.sku,
                    line.source_location,
                    line.target_location || 'EXPEDICION',
                    -validQty,
                    req.user.id,
                    line.work_order_id,
                    `Confirmación Picking con Stock Negativo Orden #${line.order_number}`
                ]);
            }
        }
        // Si es tarea de PICKING, vincular la línea confirmada a la Unidad de Carga activa
        if (line.task_type === 'PICKING' && validQty > 0) {
            let huRes = await index_js_1.db.query(`SELECT * FROM handling_units 
         WHERE work_order_id = $1 AND status = 'OPEN' 
         ORDER BY sequence_number DESC LIMIT 1`, [line.work_order_id]);
            let activeHu = huRes.rows[0];
            if (!activeHu) {
                const countRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1`, [line.work_order_id]);
                const seq = Number(countRes.rows[0].count || 0) + 1;
                const huCode = `UC-${line.order_number}-${String(seq).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;
                const newHuRes = await index_js_1.db.query(`INSERT INTO handling_units (tenant_id, work_order_id, hu_code, sequence_number, status)
           VALUES ($1, $2, $3, $4, 'OPEN')
           RETURNING *`, [line.tenant_id, line.work_order_id, huCode, seq]);
                activeHu = newHuRes.rows[0];
            }
            await index_js_1.db.query(`UPDATE order_lines 
         SET handling_unit_id = $1, hu_code = $2 
         WHERE id = $3`, [activeHu.id, activeHu.hu_code, lineId]);
            // El número de unidades de carga define la cantidad de bultos del pedido
            await index_js_1.db.query(`UPDATE work_orders 
         SET packages_count = (SELECT COUNT(*) FROM handling_units WHERE work_order_id = $1 AND status != 'DAMAGED')
         WHERE id = $1`, [line.work_order_id]);
        }
        let replenishmentOrder = null;
        let inventoryOrder = null;
        // Si fue PICKING con faltante (discrepancy > 0):
        // Disparar automáticamente la orden de reposición en AWAITING_LOCATION para el Jefe de Operaciones
        if (isShortageInPicking && settings.auto_create_replenishment_on_shortage !== false) {
            const repRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes, parent_order_id)
         VALUES ($1, $2, 'TRANSFER', 'HIGH', 'AWAITING_LOCATION', $3, $4)
         RETURNING id, order_number`, [
                line.tenant_id,
                `REP-${line.order_number}-${Date.now().toString().slice(-4)}`,
                `Reposición requerida por faltante de ${discrepancy} UN en ${line.source_location} (SKU: ${line.sku}). Pendiente de indicar coordenada de reserva por Jefe de Operaciones.`,
                line.work_order_id
            ]);
            replenishmentOrder = repRes.rows[0];
            await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, target_location, expected_qty, notes)
         VALUES ($1, $2, $3, 'PENDIENTE_DEFINIR', $4, $5, 'Bajar pallet hacia zona de picking')`, [replenishmentOrder.id, line.sku, line.description, line.source_location, discrepancy]);
            // Si el check de auditoría automática está activo, disparar también inventario
            if (settings.auto_create_inventory_count_on_shortage === true) {
                const invRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes, parent_order_id)
           VALUES ($1, $2, 'INVENTORY', 'HIGH', $3, $4)
           RETURNING id, order_number`, [
                    line.tenant_id,
                    `INV-AUDIT-${line.source_location}-${Date.now().toString().slice(-4)}`,
                    `Auditoría automática por discrepancia de stock (${discrepancy} UN faltante) en ${line.source_location} (SKU: ${line.sku})`,
                    line.work_order_id
                ]);
                inventoryOrder = invRes.rows[0];
                await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, expected_qty, notes)
           VALUES ($1, $2, $3, $4, $5, 'Verificar stock físico real tras quiebre declarado')`, [inventoryOrder.id, line.sku, line.description, line.source_location, discrepancy]);
            }
        }
        // Si fue una tarea de INVENTARIO:
        if (line.task_type === 'INVENTORY') {
            if (validQty === 0) {
                // CASO CRÍTICO: El inventario dio 0 (Se validó que NO hay más stock en almacén)
                // 1. NO vuelve al jefe la decisión de reposición (NO se crea orden de reposición)
                // 2. Si existía alguna reposición previa en espera de coordenada para este producto/orden, se cancela:
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'CANCELLED', 
               notes = COALESCE(notes, '') || ' [CANCELADA: Auditoría de inventario confirmó Quiebre Total (0 stock disponible)]'
           WHERE tenant_id = $1 AND status = 'AWAITING_LOCATION' 
             AND (parent_order_id = $2 OR id IN (SELECT work_order_id FROM order_lines WHERE sku = $3))`, [line.tenant_id, line.parent_order_id || line.work_order_id, line.sku]);
                // 3. El inventario queda CERRADO (Completado con quiebre confirmado)
                await index_js_1.db.query(`UPDATE order_lines 
           SET confirmed_qty = 0, discrepancy_qty = expected_qty, status = 'COMPLETED', notes = 'Quiebre confirmado: 0 UN disponibles en almacén'
           WHERE id = $1`, [lineId]);
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'COMPLETED', 
               completed_at = CURRENT_TIMESTAMP, 
               notes = COALESCE(notes, '') || ' [AUDITORÍA CERRADA: Quiebre total confirmado (Stock real: 0 UN)]'
           WHERE id = $1`, [line.work_order_id]);
                // Liberar al operario
                await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE id = $1', [req.user.id]);
                // 4. Modificar el status de los pedidos que están a la espera de ese producto ya que se validó que no hay más -> ⚠️ En Curso (Quiebre)
                const affectedOrdersRes = await index_js_1.db.query(`SELECT DISTINCT o.id, o.order_number 
           FROM work_orders o
           JOIN order_lines ol ON ol.work_order_id = o.id
           WHERE o.tenant_id = $1 
             AND o.task_type = 'PICKING'
             AND o.status IN ('PENDING', 'IN_PROGRESS', 'WITH_ISSUE')
             AND (o.id = $2 OR ol.sku = $3)`, [line.tenant_id, line.parent_order_id || '00000000-0000-0000-0000-000000000000', line.sku]);
                for (const aff of affectedOrdersRes.rows) {
                    await index_js_1.db.query(`UPDATE order_lines 
             SET status = 'SHORTAGE', 
                 notes = COALESCE(notes, '') || ' [Quiebre validado por auditoría: 0 UN disponibles]'
             WHERE work_order_id = $1 AND (sku = $2 OR status = 'SHORTAGE')`, [aff.id, line.sku]);
                    await index_js_1.db.query(`UPDATE work_orders 
             SET status = 'IN_PROGRESS',
                 notes = COALESCE(notes, '') || ' [⚠️ QUIEBRE VALIDADO POR AUDITORÍA: Stock 0 en almacén]'
             WHERE id = $1`, [aff.id]);
                }
                res.json({
                    message: `Auditoría física completada: Stock 0 validado (Quiebre total). La orden de inventario quedó cerrada y los pedidos en espera (${affectedOrdersRes.rows.length}) se actualizaron a ⚠️ En Curso (Quiebre).`,
                    confirmedQty: 0,
                    discrepancy,
                    isAuditStockoutZero: true,
                    inventoryClosed: true,
                    affectedOrdersCount: affectedOrdersRes.rows.length
                });
                return;
            }
            else if (discrepancy > 0) {
                // CASO 2: El inventario dio diferencia física (-discrepancy UN)
                // Regla: "si el inventario da diferencia no hace nada" (no reactiva el pedido para recolección)
                await index_js_1.db.query(`UPDATE order_lines 
           SET confirmed_qty = $1, discrepancy_qty = $2, status = 'COMPLETED', notes = 'Auditoría con diferencia física (-' || $2 || ' UN)'
           WHERE id = $3`, [validQty, discrepancy, lineId]);
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'COMPLETED', 
               completed_at = CURRENT_TIMESTAMP, 
               notes = COALESCE(notes, '') || ' [AUDITORÍA CERRADA CON DIFERENCIA: Faltante físico confirmado de ' || $1 || ' UN]'
           WHERE id = $2`, [discrepancy, line.work_order_id]);
                await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE id = $1', [req.user.id]);
                res.json({
                    message: `Auditoría física completada con diferencia (-${discrepancy} UN). No se reactivó la orden de picking al existir faltante físico confirmado.`,
                    confirmedQty: validQty,
                    discrepancy,
                    isAuditDifference: true
                });
                return;
            }
            else {
                // CASO 3: ¡EN EL INVENTARIO SE ENCONTRÓ OK LA MERCADERÍA! (discrepancy <= 0 o validQty >= expected_qty)
                // 1. Cerrar la orden de inventario conforme al 100%
                await index_js_1.db.query(`UPDATE order_lines 
           SET confirmed_qty = expected_qty, discrepancy_qty = 0, status = 'COMPLETED', notes = 'Stock físico auditado y verificado OK en rack'
           WHERE id = $1`, [lineId]);
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'COMPLETED', 
               completed_at = CURRENT_TIMESTAMP, 
               notes = COALESCE(notes, '') || ' [AUDITORÍA CONFORME: Mercadería verificada OK en rack]'
           WHERE id = $1`, [line.work_order_id]);
                await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE id = $1', [req.user.id]);
                // 2. Cancelar reposición pendiente en AWAITING_LOCATION si existía (la mercadería ya está en el rack)
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'CANCELLED', 
               notes = COALESCE(notes, '') || ' [CANCELADA: Mercadería verificada presente en rack de picking por auditoría]'
           WHERE tenant_id = $1 AND status = 'AWAITING_LOCATION' 
             AND (parent_order_id = $2 OR id IN (SELECT work_order_id FROM order_lines WHERE sku = $3))`, [line.tenant_id, line.parent_order_id || line.work_order_id, line.sku]);
                // 3. Identificar la orden de picking original (ej: 444444)
                let parentOrderId = line.parent_order_id;
                if (parentOrderId) {
                    const pCheck = await index_js_1.db.query('SELECT id, task_type, parent_order_id FROM work_orders WHERE id = $1', [parentOrderId]);
                    if (pCheck.rows.length > 0) {
                        const p = pCheck.rows[0];
                        if (p.task_type === 'TRANSFER' && p.parent_order_id) {
                            parentOrderId = p.parent_order_id;
                        }
                    }
                }
                if (!parentOrderId) {
                    const findPicking = await index_js_1.db.query(`SELECT DISTINCT o.id 
             FROM work_orders o
             JOIN order_lines ol ON ol.work_order_id = o.id
             WHERE o.tenant_id = $1 AND o.task_type = 'PICKING' AND ol.sku = $2 AND (ol.status = 'SHORTAGE' OR ol.discrepancy_qty > 0 OR o.status = 'WITH_ISSUE')
             ORDER BY o.created_at DESC LIMIT 1`, [line.tenant_id, line.sku]);
                    if (findPicking.rows.length > 0) {
                        parentOrderId = findPicking.rows[0].id;
                    }
                }
                let parentOrderNumber = '';
                let parentDestination = 'Zona de Despacho';
                if (parentOrderId) {
                    const parentOrderRes = await index_js_1.db.query(`SELECT id, order_number, target_location, notes, status FROM work_orders WHERE id = $1`, [parentOrderId]);
                    if (parentOrderRes.rows.length > 0) {
                        const pData = parentOrderRes.rows[0];
                        parentOrderNumber = pData.order_number;
                        parentDestination = pData.target_location || 'Zona de Despacho';
                        // Reactivar las líneas de picking que tenían faltante,
                        // dejando expected_qty con el saldo exacto que faltaba recolectar
                        await index_js_1.db.query(`UPDATE order_lines 
               SET expected_qty = CASE WHEN discrepancy_qty > 0 THEN discrepancy_qty ELSE expected_qty END, 
                   confirmed_qty = 0, 
                   discrepancy_qty = 0, 
                   status = 'PENDING', 
                   notes = 'Stock confirmado en rack por auditoría. Listo para recolectar saldo faltante.'
               WHERE work_order_id = $1 AND (status = 'SHORTAGE' OR discrepancy_qty > 0 OR sku = $2)`, [parentOrderId, line.sku]);
                        // Reactivar la orden de picking: vuelve a PENDING, sin usuario asignado, con Prioridad HIGH
                        // para que un pickeador la tome y complete las unidades que faltan
                        await index_js_1.db.query(`UPDATE work_orders 
               SET status = 'PENDING', 
                   assigned_user_id = NULL, 
                   priority = 'HIGH', 
                   notes = COALESCE(notes, '') || ' [STOCK VERIFICADO EN RACK: Recolectar saldo faltante y consolidar en: ' || $1 || ']'
               WHERE id = $2`, [parentDestination, parentOrderId]);
                    }
                }
                res.json({
                    message: `Auditoría conforme (Stock OK en rack). Se reactivó la orden de picking #${parentOrderNumber || 'origen'} en estado PENDIENTE para que un pickeador recolecte las unidades faltantes y complete el pedido.`,
                    confirmedQty: validQty,
                    discrepancy: 0,
                    isAuditStockOk: true,
                    reactivatedParentOrder: parentOrderId,
                    parentOrderNumber
                });
                return;
            }
        }
        if (packagesCount !== undefined) {
            await index_js_1.db.query('UPDATE work_orders SET packages_count = packages_count + $1 WHERE id = $2', [Number(packagesCount), line.work_order_id]);
        }
        // Hook de Gamificación e Inteligencia Táctica
        let gamification = null;
        try {
            const isTransfer = line.task_type === 'TRANSFER';
            const isInventory = line.task_type === 'INVENTORY';
            const eventType = isTransfer ? 'TRANSFER_CONFIRMED' : (isInventory ? 'INVENTORY_CONFIRMED' : (isShortageInPicking ? 'SHORTAGE_REPORTED' : 'SCAN_CONFIRMED'));
            gamification = await gamification_service_js_1.GamificationService.processActionHook({
                userId: req.user.id,
                tenantId: line.tenant_id,
                eventType,
                workOrderId: line.work_order_id,
                quantity: validQty,
                durationSeconds: 15,
                notes: isShortageInPicking ? `Faltante de ${discrepancy} UN` : 'Confirmación limpia'
            });
        }
        catch (gErr) {
            console.warn('Gamification confirm hook error:', gErr);
        }
        res.json({
            message: isShortageInPicking
                ? `Línea confirmada con faltante de ${discrepancy} UN. Se envió la alerta de reposición al Jefe de Operaciones.`
                : 'Línea confirmada exitosamente.',
            confirmedQty: validQty,
            discrepancy,
            shortageReported: isShortageInPicking,
            replenishmentOrder,
            inventoryOrder,
            gamification
        });
    }
    catch (error) {
        console.error('Error confirmando línea:', error);
        res.status(500).json({ error: 'Error al confirmar línea de trabajo.' });
    }
});
// 7. Reportar Faltante con checks generales
router.post('/lines/:lineId/shortage', auth_js_1.authMiddleware, async (req, res) => {
    const { lineId } = req.params;
    const { actualQtyFound, notes } = req.body;
    try {
        const lineRes = await index_js_1.db.query(`SELECT l.*, o.tenant_id, o.task_type, o.order_number, o.parent_order_id, t.settings
       FROM order_lines l
       JOIN work_orders o ON l.work_order_id = o.id
       JOIN tenants t ON o.tenant_id = t.id
       WHERE l.id = $1`, [lineId]);
        if (lineRes.rows.length === 0) {
            res.status(404).json({ error: 'Línea no encontrada.' });
            return;
        }
        const line = lineRes.rows[0];
        const settings = line.settings || {};
        const found = Number(actualQtyFound || 0);
        const missing = Number(line.expected_qty) - found;
        await index_js_1.db.query(`UPDATE order_lines 
       SET confirmed_qty = $1, discrepancy_qty = $2, status = 'SHORTAGE', notes = $3
       WHERE id = $4`, [found, missing, notes || 'Faltante reportado por el operario', lineId]);
        // Si fue en INVENTARIO y se confirmó 0 stock (Quiebre absoluto):
        if (line.task_type === 'INVENTORY' && found === 0) {
            await index_js_1.db.query(`UPDATE work_orders 
         SET status = 'CANCELLED', 
             notes = COALESCE(notes, '') || ' [CANCELADA: Auditoría de inventario confirmó Quiebre Total (0 stock disponible)]'
         WHERE tenant_id = $1 AND status = 'AWAITING_LOCATION' 
           AND (parent_order_id = $2 OR id IN (SELECT work_order_id FROM order_lines WHERE sku = $3))`, [line.tenant_id, line.parent_order_id || line.work_order_id, line.sku]);
            await index_js_1.db.query(`UPDATE order_lines 
         SET confirmed_qty = 0, discrepancy_qty = expected_qty, status = 'COMPLETED', notes = 'Quiebre confirmado: 0 UN disponibles en almacén'
         WHERE id = $1`, [lineId]);
            await index_js_1.db.query(`UPDATE work_orders 
         SET status = 'COMPLETED', 
             completed_at = CURRENT_TIMESTAMP, 
             notes = COALESCE(notes, '') || ' [AUDITORÍA CERRADA: Quiebre total confirmado (Stock real: 0 UN)]'
         WHERE id = $1`, [line.work_order_id]);
            await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE id = $1', [req.user.id]);
            const affectedOrdersRes = await index_js_1.db.query(`SELECT DISTINCT o.id, o.order_number 
         FROM work_orders o
         JOIN order_lines ol ON ol.work_order_id = o.id
         WHERE o.tenant_id = $1 
           AND o.task_type = 'PICKING'
           AND o.status IN ('PENDING', 'IN_PROGRESS', 'WITH_ISSUE')
           AND (o.id = $2 OR ol.sku = $3)`, [line.tenant_id, line.parent_order_id || '00000000-0000-0000-0000-000000000000', line.sku]);
            for (const aff of affectedOrdersRes.rows) {
                await index_js_1.db.query(`UPDATE order_lines 
           SET status = 'SHORTAGE', 
               notes = COALESCE(notes, '') || ' [Quiebre validado por auditoría: 0 UN disponibles]'
           WHERE work_order_id = $1 AND (sku = $2 OR status = 'SHORTAGE')`, [aff.id, line.sku]);
                await index_js_1.db.query(`UPDATE work_orders 
           SET status = 'IN_PROGRESS',
               notes = COALESCE(notes, '') || ' [⚠️ QUIEBRE VALIDADO POR AUDITORÍA: Stock 0 en almacén]'
           WHERE id = $1`, [aff.id]);
            }
            res.json({
                message: 'Auditoría física completada: Se confirmó stock 0 (Quiebre total). La orden de inventario quedó cerrada y los pedidos en espera se marcaron en ⚠️ En Curso (Quiebre).',
                missingQty: missing,
                isAuditStockoutZero: true,
                inventoryClosed: true,
                affectedOrdersCount: affectedOrdersRes.rows.length
            });
            return;
        }
        let replenishmentOrder = null;
        let inventoryOrder = null;
        // 1. DISPARADOR DE REPOSICIÓN INTELIGENTE (Siempre se crea en AWAITING_LOCATION para que el Jefe indique de qué posición sacar)
        if (missing > 0 && settings.auto_create_replenishment_on_shortage !== false) {
            const repRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes, parent_order_id)
         VALUES ($1, $2, 'TRANSFER', 'HIGH', 'AWAITING_LOCATION', $3, $4)
         RETURNING id, order_number, task_type`, [
                line.tenant_id,
                `REP-${line.order_number}-${Date.now().toString().slice(-4)}`,
                `Reposición requerida por faltante de ${missing} UN en ${line.source_location} (SKU: ${line.sku}). Pendiente de indicar coordenada de reserva por Jefe de Operaciones.`,
                line.work_order_id
            ]);
            replenishmentOrder = repRes.rows[0];
            await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, target_location, expected_qty, notes)
         VALUES ($1, $2, $3, 'PENDIENTE_DEFINIR', $4, $5, 'Bajar pallet hacia zona de picking')`, [replenishmentOrder.id, line.sku, line.description, line.source_location, missing]);
        }
        // 2. DISPARADOR DE AUDITORÍA DE INVENTARIO:
        if (missing > 0 && settings.auto_create_inventory_count_on_shortage === true) {
            const invRes = await index_js_1.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes, parent_order_id)
         VALUES ($1, $2, 'INVENTORY', 'HIGH', $3, $4)
         RETURNING id, order_number, task_type`, [
                line.tenant_id,
                `INV-AUDIT-${line.source_location}-${Date.now().toString().slice(-4)}`,
                `Auditoría automática por discrepancia de stock (${missing} UN faltante) en ${line.source_location} (SKU: ${line.sku})`,
                line.work_order_id
            ]);
            inventoryOrder = invRes.rows[0];
            await index_js_1.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, expected_qty, notes)
         VALUES ($1, $2, $3, $4, $5, 'Verificar stock físico real tras quiebre declarado')`, [inventoryOrder.id, line.sku, line.description, line.source_location, missing]);
        }
        // Hook de Gamificación para Faltante (Daño táctico HP / reset de racha)
        let gamification = null;
        try {
            gamification = await gamification_service_js_1.GamificationService.processActionHook({
                userId: req.user.id,
                tenantId: line.tenant_id,
                eventType: 'SHORTAGE_REPORTED',
                workOrderId: line.work_order_id,
                notes: notes || 'Faltante reportado por el operario'
            });
        }
        catch (gErr) {
            console.warn('Gamification shortage hook error:', gErr);
        }
        res.json({
            message: 'Faltante registrado.',
            missingQty: missing,
            replenishmentOrder,
            inventoryOrder,
            gamification
        });
    }
    catch (error) {
        console.error('Error registrando faltante:', error);
        res.status(500).json({ error: 'Error procesando faltante.' });
    }
});
// 8. Cierre de Orden con cálculo de Duración y Esfuerzo para Telemetría / Machine Learning
router.post('/:id/complete', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { dropoffLocation } = req.body;
    try {
        const checkRes = await index_js_1.db.query(`SELECT COUNT(*) as shortages 
       FROM order_lines 
       WHERE work_order_id = $1 AND status = 'SHORTAGE'`, [id]);
        const hasShortage = Number(checkRes.rows[0].shortages) > 0;
        const finalStatus = hasShortage ? 'WITH_ISSUE' : 'COMPLETED';
        // Calcular telemetría del pedido: Total de ítems confirmados y cantidad de ubicaciones distintas visitadas
        const statsRes = await index_js_1.db.query(`SELECT COALESCE(SUM(confirmed_qty), 0) as total_items,
              COUNT(DISTINCT source_location) as distinct_locations
       FROM order_lines
       WHERE work_order_id = $1`, [id]);
        const totalItems = Number(statsRes.rows[0].total_items);
        const distinctLocations = Number(statsRes.rows[0].distinct_locations);
        // Calcular duración en segundos (diferencia entre ahora y started_at, o mínimo 10 seg si fue instantáneo)
        const orderTimeRes = await index_js_1.db.query(`SELECT started_at, created_at FROM work_orders WHERE id = $1`, [id]);
        const orderTimes = orderTimeRes.rows[0];
        const startTime = orderTimes?.started_at ? new Date(orderTimes.started_at).getTime() : new Date(orderTimes?.created_at || Date.now()).getTime();
        const durationSeconds = Math.max(10, Math.round((Date.now() - startTime) / 1000));
        await index_js_1.db.query(`UPDATE work_orders 
       SET status = $1, 
           target_location = COALESCE($2, target_location),
           notes = notes || CASE WHEN $2 IS NOT NULL THEN ' [Dejado en: ' || $2 || ']' ELSE '' END,
           completed_at = CURRENT_TIMESTAMP,
           duration_seconds = $3,
           total_items_count = $4,
           distinct_locations_count = $5
       WHERE id = $6 AND tenant_id = $7`, [finalStatus, dropoffLocation || null, durationSeconds, totalItems, distinctLocations, id, tenantId]);
        if (req.user.role !== 'CENTRAL') {
            await index_js_1.db.query('UPDATE users SET status = \'AVAILABLE\' WHERE id = $1', [req.user.id]);
        }
        // Telemetría: Evaluar balance de colaboradores al finalizar la tarea
        if (tenantId) {
            (0, telemetry_routes_js_1.evaluateWorkforceOnTaskCompletion)(tenantId, req.user.id).catch(err => {
                console.warn('Error en telemetría post-completitud de orden:', err);
            });
        }
        // Hook de Gamificación para Cierre de Misión (XP de misión completada + restauración de salud)
        let gamification = null;
        try {
            gamification = await gamification_service_js_1.GamificationService.processActionHook({
                userId: req.user.id,
                tenantId: tenantId,
                eventType: 'ORDER_COMPLETED',
                workOrderId: Array.isArray(id) ? id[0] : id,
                durationSeconds,
                quantity: totalItems
            });
        }
        catch (gErr) {
            console.warn('Gamification order complete hook error:', gErr);
        }
        res.json({
            message: `Orden finalizada con éxito. Esfuerzo registrado: ${durationSeconds} seg.`,
            finalStatus,
            durationSeconds,
            totalItems,
            distinctLocations,
            gamification
        });
    }
    catch (error) {
        console.error('Error al finalizar orden:', error);
        res.status(500).json({ error: 'Error al finalizar la orden.' });
    }
});
// 9. Telemetría y Dataset de Machine Learning para Planificación de Turnos de 8 Horas
router.get('/metrics/shift-prediction', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId || req.query.tenantId;
    try {
        const tenantInfoRes = await index_js_1.db.query(`SELECT id, business_name, subdomain FROM tenants WHERE id = $1`, [tenantId]);
        const tenantInfo = tenantInfoRes.rows[0];
        const ordersRes = await index_js_1.db.query(`SELECT o.id, o.order_number, o.task_type, o.duration_seconds, o.packages_count,
              o.total_items_count, o.distinct_locations_count,
              (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id) as lines_count,
              u.full_name as operator_name, u.role as operator_role,
              o.started_at, o.completed_at
       FROM work_orders o
       LEFT JOIN users u ON o.assigned_user_id = u.id
       WHERE o.tenant_id = $1 AND o.status IN ('COMPLETED', 'WITH_ISSUE') AND o.duration_seconds IS NOT NULL
       ORDER BY o.completed_at DESC`, [tenantId]);
        const completed = ordersRes.rows;
        const totalOrdersCompleted = completed.length;
        let avgSecondsPerOrder = 0;
        let avgSecondsPerItem = 0;
        let avgSecondsPerLine = 0;
        if (totalOrdersCompleted > 0) {
            const sumDuration = completed.reduce((acc, o) => acc + Number(o.duration_seconds || 0), 0);
            const sumItems = completed.reduce((acc, o) => acc + Number(o.total_items_count || 1), 0);
            const sumLines = completed.reduce((acc, o) => acc + Number(o.lines_count || 1), 0);
            avgSecondsPerOrder = Math.round(sumDuration / totalOrdersCompleted);
            avgSecondsPerItem = Number((sumDuration / Math.max(1, sumItems)).toFixed(1));
            avgSecondsPerLine = Number((sumDuration / Math.max(1, sumLines)).toFixed(1));
        }
        else {
            // Valores estándar iniciales (Benchmarks logísticos por defecto)
            avgSecondsPerOrder = 240; // 4 minutos
            avgSecondsPerItem = 25;
            avgSecondsPerLine = 45;
        }
        // Parámetros de turno: 8 horas brutos = 28,800 segundos.
        // Tiempo productivo neto estimado (descontando descansos / charlas = 7 horas productivas = 25,200 segundos).
        const productiveSecondsPerShift = 25200;
        const estimatedOrdersPerOperatorShift = Math.max(1, Math.floor(productiveSecondsPerShift / Math.max(30, avgSecondsPerOrder)));
        res.json({
            tenant: {
                id: tenantId,
                businessName: tenantInfo?.business_name || 'Empresa Activa',
                subdomain: tenantInfo?.subdomain || ''
            },
            totalHistoricalSamples: totalOrdersCompleted,
            benchmarks: {
                avgSecondsPerOrder,
                avgMinutesPerOrder: (avgSecondsPerOrder / 60).toFixed(1),
                avgSecondsPerItem,
                avgSecondsPerLine,
                productiveSecondsPerShift,
                estimatedOrdersPerOperatorShift
            },
            dataset: completed
        });
    }
    catch (error) {
        console.error('Error calculando telemetría de turno:', error);
        res.status(500).json({ error: 'Error calculando analíticas de esfuerzo.' });
    }
});
// 9.1 Descarga de Dataset CSV para entrenamiento de Machine Learning (Python / Scikit-learn / XGBoost)
router.get('/metrics/ml-dataset.csv', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId || req.query.tenantId;
    try {
        const ordersRes = await index_js_1.db.query(`SELECT o.id, o.order_number, o.task_type, o.duration_seconds, o.packages_count,
              o.total_items_count, o.distinct_locations_count,
              (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id) as lines_count,
              o.assigned_user_id,
              EXTRACT(DOW FROM o.created_at) as day_of_week,
              EXTRACT(HOUR FROM o.created_at) as hour_of_day
       FROM work_orders o
       WHERE o.tenant_id = $1 AND o.status IN ('COMPLETED', 'WITH_ISSUE') AND o.duration_seconds IS NOT NULL`, [tenantId]);
        let csvContent = 'order_id,order_number,task_type,lines_count,total_items,distinct_locations,packages_count,day_of_week,hour_of_day,duration_seconds\n';
        ordersRes.rows.forEach((r) => {
            csvContent += `${r.id},${r.order_number},${r.task_type},${r.lines_count},${r.total_items_count},${r.distinct_locations_count},${r.packages_count},${r.day_of_week},${r.hour_of_day},${r.duration_seconds}\n`;
        });
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="smartwms_ml_effort_dataset.csv"');
        res.send(csvContent);
    }
    catch (error) {
        res.status(500).send('Error exportando dataset.');
    }
});
// =========================================================================
// 10. UNIDADES DE CARGA (HU) & CONTROL DE DESPACHO CON REMITO DIGITAL
// =========================================================================
// 10.1 Crear o Consultar Unidad de Carga Activa para Picking
router.post('/:id/handling-units', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { action } = req.body; // 'CREATE' | 'GET_ACTIVE'
    try {
        const orderRes = await index_js_1.db.query(`SELECT id, order_number, task_type, status, packages_count FROM work_orders WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
        if (orderRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const order = orderRes.rows[0];
        // Si se pide solo obtener la activa y ya existe una OPEN:
        if (action === 'GET_ACTIVE') {
            const activeHuRes = await index_js_1.db.query(`SELECT * FROM handling_units WHERE work_order_id = $1 AND status = 'OPEN' ORDER BY sequence_number DESC LIMIT 1`, [id]);
            if (activeHuRes.rows.length > 0) {
                res.json({ hu: activeHuRes.rows[0], packagesCount: order.packages_count || 1 });
                return;
            }
        }
        // Cerrar la anterior si estaba OPEN
        await index_js_1.db.query(`UPDATE handling_units SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP 
       WHERE work_order_id = $1 AND status = 'OPEN'`, [id]);
        // Calcular siguiente secuencia
        const countRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1`, [id]);
        const seq = Number(countRes.rows[0].count || 0) + 1;
        const randomCode = Math.floor(1000 + Math.random() * 9000);
        const huCode = `UC-${order.order_number}-${String(seq).padStart(2, '0')}-${randomCode}`;
        const newHuRes = await index_js_1.db.query(`INSERT INTO handling_units (tenant_id, work_order_id, hu_code, sequence_number, status)
       VALUES ($1, $2, $3, $4, 'OPEN')
       RETURNING *`, [tenantId, id, huCode, seq]);
        // Actualizar packages_count de la orden
        await index_js_1.db.query(`UPDATE work_orders SET packages_count = $1 WHERE id = $2`, [seq, id]);
        res.json({
            message: `Unidad de Carga #${seq} (${huCode}) creada con éxito.`,
            hu: newHuRes.rows[0],
            packagesCount: seq
        });
    }
    catch (error) {
        console.error('Error gestionando Unidad de Carga:', error);
        res.status(500).json({ error: 'Error gestionando Unidad de Carga.' });
    }
});
// 10.2 Listar Unidades de Carga con sus ítems asignados
router.get('/:id/handling-units', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    try {
        const orderRes = await index_js_1.db.query(`SELECT id FROM work_orders WHERE (id::text = $1 OR order_number = $1) AND tenant_id = $2`, [id, tenantId]);
        if (orderRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const orderId = orderRes.rows[0].id;
        const husRes = await index_js_1.db.query(`SELECT hu.*,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', ol.id,
                  'sku', ol.sku,
                  'description', ol.description,
                  'confirmed_qty', ol.confirmed_qty,
                  'expected_qty', ol.expected_qty,
                  'source_location', ol.source_location
                ))
                FROM order_lines ol WHERE ol.handling_unit_id = hu.id
              ), '[]'::json) as items
       FROM handling_units hu
       WHERE hu.work_order_id = $1 AND hu.tenant_id = $2
       ORDER BY hu.sequence_number ASC`, [orderId, tenantId]);
        const unassignedRes = await index_js_1.db.query(`SELECT ol.id, ol.sku, ol.description, ol.confirmed_qty, ol.expected_qty, ol.source_location
       FROM order_lines ol
       WHERE ol.work_order_id = $1 AND ol.handling_unit_id IS NULL`, [orderId]);
        res.json({
            handlingUnits: husRes.rows,
            unassignedItems: unassignedRes.rows
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error obteniendo Unidades de Carga.' });
    }
});
// 10.3 Reembalaje y Reacondicionamiento en Estación de Despacho
router.post('/:id/dispatch/repack', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CHECKER', 'CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { action, lineId, targetHuId, damagedHuId, notes } = req.body;
    try {
        const orderRes = await index_js_1.db.query(`SELECT id, order_number FROM work_orders WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
        if (orderRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const order = orderRes.rows[0];
        if (action === 'MOVE_ITEM') {
            if (!lineId || !targetHuId) {
                res.status(400).json({ error: 'Debe indicar la línea y la Unidad de Carga destino.' });
                return;
            }
            const targetHu = await index_js_1.db.query(`SELECT hu_code FROM handling_units WHERE id = $1 AND work_order_id = $2`, [targetHuId, id]);
            if (targetHu.rows.length === 0) {
                res.status(404).json({ error: 'Unidad de Carga destino no encontrada.' });
                return;
            }
            await index_js_1.db.query(`UPDATE order_lines SET handling_unit_id = $1, hu_code = $2 WHERE id = $3 AND work_order_id = $4`, [targetHuId, targetHu.rows[0].hu_code, lineId, id]);
        }
        else if (action === 'CREATE_HU') {
            const countRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1`, [id]);
            const seq = Number(countRes.rows[0].count || 0) + 1;
            const randomCode = Math.floor(1000 + Math.random() * 9000);
            const huCode = `UC-${order.order_number}-${String(seq).padStart(2, '0')}-${randomCode}`;
            await index_js_1.db.query(`INSERT INTO handling_units (tenant_id, work_order_id, hu_code, sequence_number, status, notes)
         VALUES ($1, $2, $3, $4, 'OPEN', $5)`, [tenantId, id, huCode, seq, notes || 'Creada en estación de reembalaje']);
        }
        else if (action === 'CREATE_AND_MOVE') {
            const countRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1`, [id]);
            const seq = Number(countRes.rows[0].count || 0) + 1;
            const randomCode = Math.floor(1000 + Math.random() * 9000);
            const huCode = `UC-${order.order_number}-${String(seq).padStart(2, '0')}-${randomCode}`;
            const newHuRes = await index_js_1.db.query(`INSERT INTO handling_units (tenant_id, work_order_id, hu_code, sequence_number, status, notes)
         VALUES ($1, $2, $3, $4, 'OPEN', $5)
         RETURNING id, hu_code`, [tenantId, id, huCode, seq, notes || 'Nuevo bulto generado en control de despacho']);
            const newHuId = newHuRes.rows[0].id;
            const newHuCode = newHuRes.rows[0].hu_code;
            if (lineId) {
                await index_js_1.db.query(`UPDATE order_lines SET handling_unit_id = $1, hu_code = $2 WHERE id = $3 AND work_order_id = $4`, [newHuId, newHuCode, lineId, id]);
            }
        }
        else if (action === 'UNIFY_ALL') {
            let finalTargetHuId = targetHuId;
            if (!finalTargetHuId) {
                const firstHu = await index_js_1.db.query(`SELECT id, hu_code FROM handling_units WHERE work_order_id = $1 AND status != 'DAMAGED' ORDER BY sequence_number ASC LIMIT 1`, [id]);
                if (firstHu.rows.length === 0) {
                    res.status(400).json({ error: 'No hay Unidades de Carga activas para unificar.' });
                    return;
                }
                finalTargetHuId = firstHu.rows[0].id;
            }
            const huTarget = await index_js_1.db.query(`SELECT hu_code FROM handling_units WHERE id = $1 AND work_order_id = $2`, [finalTargetHuId, id]);
            if (huTarget.rows.length === 0) {
                res.status(404).json({ error: 'Unidad de Carga destino no encontrada.' });
                return;
            }
            const targetHuCode = huTarget.rows[0].hu_code;
            // Mover todos los ítems de la orden al bulto unificado
            await index_js_1.db.query(`UPDATE order_lines SET handling_unit_id = $1, hu_code = $2 WHERE work_order_id = $3`, [finalTargetHuId, targetHuCode, id]);
            // Eliminar los otros bultos vacíos que no sean DAMAGED
            await index_js_1.db.query(`DELETE FROM handling_units WHERE work_order_id = $1 AND id != $2 AND status != 'DAMAGED'`, [id, finalTargetHuId]);
        }
        else if (action === 'DELETE_EMPTY_HU') {
            const huToDelete = targetHuId || req.body.huId;
            if (!huToDelete) {
                res.status(400).json({ error: 'Debe especificar la Unidad de Carga a eliminar.' });
                return;
            }
            // Verificar si tiene ítems
            const hasItems = await index_js_1.db.query(`SELECT 1 FROM order_lines WHERE handling_unit_id = $1 LIMIT 1`, [huToDelete]);
            if (hasItems.rows.length > 0) {
                res.status(400).json({ error: 'No se puede eliminar un bulto que contiene mercadería. Mueve sus productos primero.' });
                return;
            }
            await index_js_1.db.query(`DELETE FROM handling_units WHERE id = $1 AND work_order_id = $2`, [huToDelete, id]);
        }
        else if (action === 'MARK_DAMAGED') {
            if (!damagedHuId) {
                res.status(400).json({ error: 'Debe indicar la Unidad de Carga dañada.' });
                return;
            }
            await index_js_1.db.query(`UPDATE handling_units SET status = 'DAMAGED', notes = COALESCE(notes, '') || ' [CAJA DAÑADA / REACONDICIONADA EN DESPACHO]'
         WHERE id = $1 AND work_order_id = $2`, [damagedHuId, id]);
            const countRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1`, [id]);
            const seq = Number(countRes.rows[0].count || 0) + 1;
            const randomCode = Math.floor(1000 + Math.random() * 9000);
            const newHuCode = `UC-${order.order_number}-${String(seq).padStart(2, '0')}-${randomCode}`;
            const newHuRes = await index_js_1.db.query(`INSERT INTO handling_units (tenant_id, work_order_id, hu_code, sequence_number, status, notes)
         VALUES ($1, $2, $3, $4, 'OPEN', 'Reemplazo por bulto dañado')
         RETURNING *`, [tenantId, id, newHuCode, seq]);
            const newHu = newHuRes.rows[0];
            await index_js_1.db.query(`UPDATE order_lines SET handling_unit_id = $1, hu_code = $2 WHERE handling_unit_id = $3 AND work_order_id = $4`, [newHu.id, newHu.hu_code, damagedHuId, id]);
        }
        // Renumerar ordenadamente los bultos activos: sequence_number = 1, 2, ... N
        const remainingHus = await index_js_1.db.query(`SELECT id FROM handling_units WHERE work_order_id = $1 AND status != 'DAMAGED' ORDER BY sequence_number ASC, created_at ASC`, [id]);
        for (let i = 0; i < remainingHus.rows.length; i++) {
            await index_js_1.db.query(`UPDATE handling_units SET sequence_number = $1 WHERE id = $2`, [i + 1, remainingHus.rows[i].id]);
        }
        const activeCountRes = await index_js_1.db.query(`SELECT COUNT(*) as count FROM handling_units WHERE work_order_id = $1 AND status != 'DAMAGED'`, [id]);
        const activePackages = Number(activeCountRes.rows[0].count || 1);
        await index_js_1.db.query(`UPDATE work_orders SET packages_count = $1 WHERE id = $2`, [activePackages, id]);
        res.json({
            message: 'Reembalaje aplicado correctamente.',
            packagesCount: activePackages
        });
    }
    catch (error) {
        console.error('Error en reembalaje:', error);
        res.status(500).json({ error: 'Error al aplicar reembalaje.' });
    }
});
// 10.4 Confirmar Control de Despacho y Generar Remito Digital
router.post('/:id/dispatch/confirm', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CHECKER', 'CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { id } = req.params;
    const { carrierName, driverName, vehiclePlate, notes } = req.body;
    try {
        const orderRes = await index_js_1.db.query(`SELECT o.*, t.business_name
       FROM work_orders o
       JOIN tenants t ON t.id = o.tenant_id
       WHERE o.id = $1 AND o.tenant_id = $2`, [id, tenantId]);
        if (orderRes.rows.length === 0) {
            res.status(404).json({ error: 'Orden no encontrada.' });
            return;
        }
        const order = orderRes.rows[0];
        const husRes = await index_js_1.db.query(`SELECT hu.*,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'sku', ol.sku,
                  'description', ol.description,
                  'qty', ol.confirmed_qty
                ))
                FROM order_lines ol WHERE ol.handling_unit_id = hu.id
              ), '[]'::json) as items
       FROM handling_units hu
       WHERE hu.work_order_id = $1 AND hu.status != 'DAMAGED'
       ORDER BY hu.sequence_number ASC`, [id]);
        const packagesCount = husRes.rows.length > 0 ? husRes.rows.length : (order.packages_count || 1);
        const randomSuffix = Math.floor(1000 + Math.random() * 9000);
        const remitoNumber = `RTO-DIG-${order.order_number}-${randomSuffix}`;
        const remitoRes = await index_js_1.db.query(`INSERT INTO dispatch_remitos (
         tenant_id, work_order_id, remito_number, packages_count,
         carrier_name, driver_name, vehicle_plate, notes, created_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`, [
            tenantId,
            id,
            remitoNumber,
            packagesCount,
            carrierName || 'Transporte Propio / Retiro en Muelle',
            driverName || 'N/A',
            vehiclePlate || 'N/A',
            notes || 'Control conforme en muelle de expedición',
            userId
        ]);
        await index_js_1.db.query(`UPDATE work_orders 
       SET status = 'DISPATCHED',
           dispatch_remito_number = $1,
           dispatched_at = CURRENT_TIMESTAMP,
           dispatched_by_user_id = $2,
           packages_count = $3
       WHERE id = $4`, [remitoNumber, userId, packagesCount, id]);
        await index_js_1.db.query(`UPDATE users SET status = 'AVAILABLE' WHERE id = $1`, [userId]);
        res.json({
            message: `¡Despacho Confirmado! Remito Digital #${remitoNumber} emitido exitosamente con ${packagesCount} bulto(s).`,
            remitoNumber,
            remito: {
                ...remitoRes.rows[0],
                businessName: order.business_name,
                orderNumber: order.order_number,
                handlingUnits: husRes.rows,
                dispatchedByName: req.user.fullName
            }
        });
    }
    catch (error) {
        console.error('Error confirmando despacho:', error);
        res.status(500).json({ error: 'Error confirmando despacho y generando remito digital.' });
    }
});
// 10.5 Obtener Detalle del Remito Digital para Impresión o PDF
router.get('/:id/dispatch/remito', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    try {
        const remitoRes = await index_js_1.db.query(`SELECT dr.*, o.order_number, o.created_at as order_created_at, o.target_location as order_destination,
              t.business_name, u.full_name as dispatched_by_user_name
       FROM dispatch_remitos dr
       JOIN work_orders o ON o.id = dr.work_order_id
       JOIN tenants t ON t.id = dr.tenant_id
       LEFT JOIN users u ON u.id = dr.created_by_user_id
       WHERE dr.work_order_id = $1 AND dr.tenant_id = $2
       ORDER BY dr.created_at DESC LIMIT 1`, [id, tenantId]);
        if (remitoRes.rows.length === 0) {
            res.status(404).json({ error: 'No se encontró remito digital para esta orden.' });
            return;
        }
        const remito = remitoRes.rows[0];
        const husRes = await index_js_1.db.query(`SELECT hu.*,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'sku', ol.sku,
                  'description', ol.description,
                  'qty', ol.confirmed_qty
                ))
                FROM order_lines ol WHERE ol.handling_unit_id = hu.id
              ), '[]'::json) as items
       FROM handling_units hu
       WHERE hu.work_order_id = $1 AND hu.status != 'DAMAGED'
       ORDER BY hu.sequence_number ASC`, [id]);
        res.json({
            ...remito,
            handlingUnits: husRes.rows
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener remito digital.' });
    }
});
exports.default = router;
