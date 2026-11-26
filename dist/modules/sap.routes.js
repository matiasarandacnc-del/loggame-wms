"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAP_TRANSACTION_CATALOG = void 0;
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const sapAuth_js_1 = require("../middleware/sapAuth.js");
const auth_routes_js_1 = require("./auth.routes.js");
const pickingStrategy_js_1 = require("./pickingStrategy.js");
const telemetry_routes_js_1 = require("./telemetry.routes.js");
exports.SAP_TRANSACTION_CATALOG = [
    {
        code: 'LS02N',
        name: 'Modificar Ubicación de Almacén',
        module: 'WM',
        category: 'Master Data & Ubicaciones',
        description: 'Gestión y parametrización de ubicaciones de almacén: bloqueos de entrada (Putaway), bloqueos de salida (Stock Removal) y orden de picking.',
        keywords: ['LS02N', 'LS02', 'UBICACION', 'BLOQUEO', 'ALMACEN', 'RACK', 'PUTAWAY', 'PICKING'],
        icon: 'map-pin',
        badgeColor: 'blue'
    },
    {
        code: 'LS02',
        name: 'Modificar Ubicación de Almacén (Rápido)',
        module: 'WM',
        category: 'Master Data & Ubicaciones',
        description: 'Acceso directo para modificar parámetros, bloqueos y capacidad de ubicaciones de almacén (alias de LS02N).',
        keywords: ['LS02', 'LS02N', 'UBICACION', 'BLOQUEO', 'ALMACEN', 'RACK', 'PUTAWAY', 'PICKING'],
        icon: 'map-pin',
        badgeColor: 'blue'
    },
    {
        code: 'LS01N',
        name: 'Crear Ubicación de Almacén',
        module: 'WM',
        category: 'Master Data & Ubicaciones',
        description: 'Creación y alta de nuevas coordenadas físicas de almacenamiento en el layout del depósito.',
        keywords: ['LS01N', 'LS01', 'ALTA UBICACION', 'NUEVA UBICACION', 'RACK', 'CREAR'],
        icon: 'plus-circle',
        badgeColor: 'blue'
    },
    {
        code: 'LS03N',
        name: 'Visualizar Ubicación de Almacén',
        module: 'WM',
        category: 'Master Data & Ubicaciones',
        description: 'Consulta de ficha técnica de la coordenada física, historial de bloqueos y quants alojados.',
        keywords: ['LS03N', 'LS03', 'CONSULTA', 'UBICACION', 'ESTADO', 'RACK'],
        icon: 'eye',
        badgeColor: 'blue'
    },
    {
        code: 'LS24',
        name: 'Existencias por Ubicación',
        module: 'WM',
        category: 'Inventario & Quants',
        description: 'Visualización detallada de quants, lotes, SKU y existencias disponibles vs reservadas en una coordenada física de almacén.',
        keywords: ['LS24', 'EXISTENCIAS', 'STOCK', 'UBICACION', 'BIN', 'QUANT', 'LOTE'],
        icon: 'layers',
        badgeColor: 'blue'
    },
    {
        code: 'LS26',
        name: 'Resumen de Stocks del Almacén',
        module: 'WM',
        category: 'Inventario Global',
        description: 'Vista consolidada de stock por material distribuido entre las diferentes áreas del almacén (Picking, Pulmón, Devoluciones, etc.).',
        keywords: ['LS26', 'STOCK', 'RESUMEN', 'MATERIAL', 'SKU', 'ALMACEN'],
        icon: 'boxes',
        badgeColor: 'blue'
    },
    {
        code: 'LT01',
        name: 'Crear OT Manual',
        module: 'WM',
        category: 'Movimientos & Traslados',
        description: 'Emisión directa de Órdenes de Transporte individuales para reubicaciones internas, transferencias bin a bin o bajada de pallets.',
        keywords: ['LT01', 'OT', 'ORDEN DE TRANSPORTE', 'TRASLADO', 'TRANSFER', 'MANUAL'],
        icon: 'arrow-right-left',
        badgeColor: 'indigo'
    },
    {
        code: 'LT03',
        name: 'Crear OT para Entrega de Salida',
        module: 'WM',
        category: 'Preparación de Pedidos',
        description: 'Generación de Orden de Transporte para preparación de pedidos y asignación de tareas de picking secuenciado.',
        keywords: ['LT03', 'PICKING', 'ENTREGA', 'DESPACHO', 'SALIDA', 'OT'],
        icon: 'clipboard-list',
        badgeColor: 'indigo'
    },
    {
        code: 'LT12',
        name: 'Confirmar Orden de Transporte',
        module: 'WM',
        category: 'Ejecución Operativa',
        description: 'Confirmación y cierre de órdenes de transporte ejecutadas por operarios o autoelevadores con registro de diferencias.',
        keywords: ['LT12', 'CONFIRMAR', 'CONFIRMACION', 'OT', 'DIFERENCIAS', 'PICKING'],
        icon: 'check-circle-2',
        badgeColor: 'emerald'
    },
    {
        code: 'MIGO',
        name: 'Movimientos de Mercancía',
        module: 'MM',
        category: 'Gestión de Stock',
        description: 'Entrada de mercancías por remito/OC (101), traspasos entre centros o almacenes (311) y ajustes de stock (701/702).',
        keywords: ['MIGO', 'ENTRADA', '101', '311', 'TRASPASO', 'REMITO', 'RECEPCION', 'MM'],
        icon: 'truck',
        badgeColor: 'amber'
    },
    {
        code: 'MMBE',
        name: 'Resumen de Stocks por Material',
        module: 'MM',
        category: 'Control de Inventarios',
        description: 'Consulta de existencias a nivel centro y almacén divididas en Libre Utilización, Control de Calidad y Stock Bloqueado.',
        keywords: ['MMBE', 'STOCK', 'MATERIAL', 'LIBRE UTILIZACION', 'BLOQUEADO', 'CALIDAD'],
        icon: 'pie-chart',
        badgeColor: 'amber'
    },
    {
        code: 'MB51',
        name: 'Lista Documentos de Material (Kardex)',
        module: 'MM',
        category: 'Auditoría & Trazabilidad',
        description: 'Kardex histórico de movimientos de mercadería con trazabilidad de fechas, tipo de movimiento, usuario y remitos.',
        keywords: ['MB51', 'KARDEX', 'HISTORIAL', 'MOVIMIENTOS', 'DOCUMENTOS', 'AUDITORIA'],
        icon: 'history',
        badgeColor: 'purple'
    },
    {
        code: 'VL06O',
        name: 'Monitor de Entregas de Salida',
        module: 'SD/LE',
        category: 'Expedición & Despacho',
        description: 'Monitor de expedición para control de bultos preparados, pendientes de salida de mercancías y despacho de camiones.',
        keywords: ['VL06O', 'VL06', 'MONITOR', 'EXPEDICION', 'DESPACHO', 'CAMIONES', 'ENTREGAS'],
        icon: 'send',
        badgeColor: 'rose'
    },
    {
        code: 'MM01',
        name: 'Crear Material / Ficha Técnica',
        module: 'MM',
        category: 'Maestro de Materiales',
        description: 'Alta de nuevo material en catálogo maestro: definición de lotes obligatorios, control de vencimiento, almacenamiento sugerido y estrategia de picking (FEFO/FIFO).',
        keywords: ['MM01', 'CREAR', 'PRODUCTO', 'MATERIAL', 'SKU', 'ALTA', 'FEFO', 'LOTE'],
        icon: 'package-plus',
        badgeColor: 'indigo'
    },
    {
        code: 'MM02',
        name: 'Modificar Material',
        module: 'MM',
        category: 'Maestro de Materiales',
        description: 'Modificación de parámetros maestros: trazabilidad de lote, fecha de vencimiento, vida útil mínima, tipo de almacenamiento y estrategia de picking.',
        keywords: ['MM02', 'MODIFICAR', 'EDITAR', 'MATERIAL', 'PRODUCTO', 'SKU'],
        icon: 'edit',
        badgeColor: 'indigo'
    },
    {
        code: 'MM03',
        name: 'Visualizar Material',
        module: 'MM',
        category: 'Maestro de Materiales',
        description: 'Consulta de ficha técnica de producto: datos de empaque, política de almacenamiento y resumen de existencias por lote.',
        keywords: ['MM03', 'VISUALIZAR', 'CONSULTAR', 'FICHA', 'MATERIAL', 'PRODUCTO'],
        icon: 'package-search',
        badgeColor: 'indigo'
    }
];
const router = (0, express_1.Router)();
// 1. GET /api/sap/transactions - Catálogo disponible y descripción
router.get('/transactions', (_req, res) => {
    res.json({
        total: exports.SAP_TRANSACTION_CATALOG.length,
        transactions: exports.SAP_TRANSACTION_CATALOG
    });
});
// 2. GET /api/sap/user-permissions - Permisos de transacciones del usuario actual
router.get('/user-permissions', auth_js_1.authMiddleware, async (req, res) => {
    try {
        const userRes = await index_js_1.db.query(`SELECT id, username, full_name, role, allowed_transactions
       FROM users
       WHERE id = $1`, [req.user.id]);
        if (userRes.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado.' });
            return;
        }
        const user = userRes.rows[0];
        const isSuperAdmin = user.role === 'SUPERADMIN';
        const isCentral = user.role === 'CENTRAL';
        // Parsear transacciones permitidas
        let allowed = (0, auth_routes_js_1.parsePostgresArray)(user.allowed_transactions);
        // Si es SUPERADMIN o CENTRAL y no tiene restricciones específicas, otorgar catálogo completo
        if ((isSuperAdmin || isCentral) && (!allowed || allowed.length === 0)) {
            allowed = exports.SAP_TRANSACTION_CATALOG.map(t => t.code);
        }
        res.json({
            userId: user.id,
            username: user.username,
            fullName: user.full_name,
            role: user.role,
            isSuperAdmin,
            allowedTransactions: allowed
        });
    }
    catch (error) {
        console.error('Error obteniendo permisos SAP:', error);
        res.status(500).json({ error: 'Error al consultar permisos de transacciones SAP.' });
    }
});
// 3. POST /api/sap/validate - Validar si una transacción específica está autorizada
router.post('/validate', auth_js_1.authMiddleware, async (req, res) => {
    const { transactionCode } = req.body;
    if (!transactionCode) {
        res.status(400).json({ error: 'Código de transacción requerido.' });
        return;
    }
    const cleanTx = String(transactionCode).trim().toUpperCase().replace(/^\/N|^\/O/, '');
    const txMeta = exports.SAP_TRANSACTION_CATALOG.find(t => t.code.toUpperCase() === cleanTx);
    if (!txMeta) {
        res.status(404).json({
            allowed: false,
            transactionCode: cleanTx,
            error: `La transacción "${cleanTx}" no existe en el catálogo del sistema SAP SmartWMS.`
        });
        return;
    }
    try {
        const userRes = await index_js_1.db.query(`SELECT role, allowed_transactions FROM users WHERE id = $1`, [req.user.id]);
        const user = userRes.rows[0];
        const isSuperAdmin = user?.role === 'SUPERADMIN';
        const allowedList = (0, auth_routes_js_1.parsePostgresArray)(user?.allowed_transactions).map(t => t.toUpperCase());
        const isAllowed = isSuperAdmin ||
            allowedList.includes(cleanTx) ||
            (cleanTx === 'LS02' && allowedList.includes('LS02N')) ||
            (cleanTx === 'LS02N' && allowedList.includes('LS02')) ||
            (cleanTx === 'LS01' && allowedList.includes('LS01N')) ||
            (cleanTx === 'LS01N' && allowedList.includes('LS01')) ||
            (cleanTx === 'LS03' && allowedList.includes('LS03N')) ||
            (cleanTx === 'LS03N' && allowedList.includes('LS03'));
        if (!isAllowed) {
            res.status(403).json({
                allowed: false,
                transactionCode: cleanTx,
                transaction: txMeta,
                error: `⛔ Sin autorización para la transacción ${cleanTx}`
            });
            return;
        }
        res.json({
            allowed: true,
            transactionCode: cleanTx,
            transaction: txMeta,
            message: `Transacción ${cleanTx} autorizada.`
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error verificando autorización de transacción.' });
    }
});
// 4. Endpoints auxiliares para pantallas transaccionales en vivo
// LS24 - Existencias por Ubicación (Protegido por TX LS24 o LS26)
router.get('/ls24/bin-stock', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)(['LS24', 'LS26']), async (req, res) => {
    const locationCode = String(req.query.binCode || '').trim();
    const tenantId = req.user.tenantId;
    if (!tenantId) {
        res.status(400).json({ error: 'Operación no válida para Superadmin global sin tenant.' });
        return;
    }
    if (!locationCode) {
        res.status(400).json({ error: 'Coordenada de ubicación requerida.' });
        return;
    }
    try {
        const binRes = await index_js_1.db.query(`SELECT * FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = UPPER($2) LIMIT 1`, [tenantId, locationCode]);
        if (binRes.rows.length === 0) {
            res.status(404).json({ error: `La ubicación "${locationCode}" no existe en este almacén.` });
            return;
        }
        const bin = binRes.rows[0];
        const stocksRes = await index_js_1.db.query(`SELECT * FROM storage_bin_stocks WHERE tenant_id = $1 AND storage_bin_id = $2 ORDER BY sku ASC`, [tenantId, bin.id]);
        res.json({
            bin,
            stocks: stocksRes.rows
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error consultando existencias de la ubicación.' });
    }
});
// MB51 - Historial Kardex de Documentos de Material (Protegido por TX MB51 o MMBE)
router.get('/mb51/movements', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)(['MB51', 'MMBE']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const sku = req.query.sku ? String(req.query.sku).trim() : null;
    if (!tenantId) {
        res.status(400).json({ error: 'Tenant requerido.' });
        return;
    }
    try {
        let query = `
      SELECT km.*, u.full_name as user_full_name, u.username as user_name
      FROM stock_kardex_movements km
      LEFT JOIN users u ON km.user_id = u.id
      WHERE km.tenant_id = $1
    `;
        const params = [tenantId];
        if (sku) {
            params.push(sku);
            query += ` AND km.sku = $${params.length}`;
        }
        query += ' ORDER BY km.created_at DESC LIMIT 100';
        const result = await index_js_1.db.query(query, params);
        res.json({ movements: result.rows });
    }
    catch (err) {
        res.status(500).json({ error: 'Error consultando movimientos de material.' });
    }
});
// =========================================================================
// LT01 & LT12 - GESTIÓN Y CONFIRMACIÓN TRANSACCIONAL DE ÓRDENES DE TRANSPORTE
// =========================================================================
// LT01: Consultar Quants y materiales disponibles en la ubicación origen (Protegido por TX LT01)
router.get('/lt01/bin-quants', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT01'), async (req, res) => {
    const tenantId = req.user.tenantId;
    const locationCode = String(req.query.binCode || '').trim();
    const requestedStrategy = req.query.strategy ? String(req.query.strategy).toUpperCase() : undefined;
    if (!tenantId) {
        res.status(400).json({ error: 'Tenant requerido.' });
        return;
    }
    if (!locationCode) {
        res.status(400).json({ error: 'Debe ingresar la coordenada de ubicación.' });
        return;
    }
    try {
        const binRes = await index_js_1.db.query(`SELECT * FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = UPPER($2) LIMIT 1`, [tenantId, locationCode]);
        if (binRes.rows.length === 0) {
            res.status(404).json({ error: `La ubicación origen "${locationCode}" no existe en el maestro de almacén.` });
            return;
        }
        const bin = binRes.rows[0];
        // Obtener estrategia de picking activa
        let activeStrategy = requestedStrategy;
        if (!activeStrategy) {
            const tRes = await index_js_1.db.query('SELECT settings, picking_strategy FROM tenants WHERE id = $1', [tenantId]);
            activeStrategy = tRes.rows[0]?.picking_strategy || tRes.rows[0]?.settings?.picking_strategy || 'FIFO';
        }
        const stocksRes = await index_js_1.db.query(`SELECT s.id, s.sku, s.description, s.batch_number, s.expiry_date, s.total_qty, s.reserved_qty, 
              (s.total_qty - s.reserved_qty) as available_qty, s.last_movement_at,
              b.location_code, b.picking_sort_order
       FROM storage_bin_stocks s
       JOIN storage_bins b ON s.storage_bin_id = b.id
       WHERE s.tenant_id = $1 AND s.storage_bin_id = $2 AND (s.total_qty - s.reserved_qty) > 0`, [tenantId, bin.id]);
        // Ordenar quants según la estrategia de picking activa
        const sortedQuants = (0, pickingStrategy_js_1.sortQuantsByStrategy)(stocksRes.rows, activeStrategy);
        res.json({
            bin,
            activeStrategy,
            strategyDetails: (activeStrategy && pickingStrategy_js_1.PICKING_STRATEGIES[activeStrategy]) || pickingStrategy_js_1.PICKING_STRATEGIES.FIFO,
            quants: sortedQuants
        });
    }
    catch (err) {
        console.error('Error consultando quants de ubicación en LT01:', err);
        res.status(500).json({ error: 'Error consultando existencias de la ubicación.' });
    }
});
// LT01: Crear Orden de Transporte Atómica con Transacción (Protegido por TX LT01)
router.post('/lt01/create-to', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT01'), async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { sourceLocation, targetLocation, items, // array of { sku, batch_number, quantity, description }
    confirmImmediately, notes, pickingStrategy } = req.body;
    if (!sourceLocation || !targetLocation || !Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Faltan parámetros: ubicación origen, destino y al menos 1 producto a mover.' });
        return;
    }
    const cleanSource = String(sourceLocation).trim().toUpperCase();
    const cleanTarget = String(targetLocation).trim().toUpperCase();
    if (cleanSource === cleanTarget) {
        res.status(400).json({ error: 'La ubicación origen y destino no pueden ser iguales.' });
        return;
    }
    try {
        const result = await (0, index_js_1.withTransaction)(async (tx) => {
            // 1. Validar ubicación origen
            const sourceBinRes = await tx.query('SELECT * FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = $2', [tenantId, cleanSource]);
            if (sourceBinRes.rows.length === 0) {
                throw new Error(`Ubicación origen "${cleanSource}" no encontrada.`);
            }
            const sourceBin = sourceBinRes.rows[0];
            if (sourceBin.is_picking_blocked) {
                throw new Error(`La ubicación origen "${cleanSource}" tiene bloqueo de salida: ${sourceBin.block_reason || 'Bloqueado'}`);
            }
            // 2. Validar ubicación destino
            const targetBinRes = await tx.query('SELECT * FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = $2', [tenantId, cleanTarget]);
            if (targetBinRes.rows.length === 0) {
                throw new Error(`Ubicación destino "${cleanTarget}" no encontrada.`);
            }
            const targetBin = targetBinRes.rows[0];
            if (targetBin.is_putaway_blocked) {
                throw new Error(`La ubicación destino "${cleanTarget}" tiene bloqueo de entrada: ${targetBin.block_reason || 'Bloqueado'}`);
            }
            // 3. Validar regla de Monoproducto en destino
            if (targetBin.allow_mixed_storage === false) {
                const distinctSkuCount = new Set(items.map((i) => String(i.sku).trim().toUpperCase())).size;
                if (distinctSkuCount > 1) {
                    throw new Error(`La ubicación destino "${cleanTarget}" es Monoproducto y no admite trasladar más de 1 SKU diferente a la vez.`);
                }
                const firstSku = String(items[0].sku).trim().toUpperCase();
                const existingOtherSkuRes = await tx.query('SELECT sku FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku != $2 AND total_qty > 0 LIMIT 1', [targetBin.id, firstSku]);
                if (existingOtherSkuRes.rows.length > 0) {
                    throw new Error(`La ubicación destino "${cleanTarget}" es Monoproducto y ya posee stock de "${existingOtherSkuRes.rows[0].sku}".`);
                }
            }
            // 4. Validar existencia y disponibilidad en origen para cada ítem (con FOR UPDATE si aplica)
            for (const item of items) {
                const cleanSku = String(item.sku).trim().toUpperCase();
                const cleanBatch = String(item.batch_number || 'LOTE-STD').trim().toUpperCase();
                const qty = Number(item.quantity) || 0;
                if (qty <= 0) {
                    throw new Error(`La cantidad a trasladar para ${cleanSku} debe ser mayor a 0.`);
                }
                const stockCheck = await tx.query('SELECT id, total_qty, reserved_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [sourceBin.id, cleanSku, cleanBatch]);
                if (stockCheck.rows.length === 0) {
                    throw new Error(`No hay stock de "${cleanSku}" (Lote: ${cleanBatch}) en "${cleanSource}".`);
                }
                const available = Number(stockCheck.rows[0].total_qty) - Number(stockCheck.rows[0].reserved_qty);
                if (available < qty) {
                    throw new Error(`Stock insuficiente de "${cleanSku}": disponible ${available} un., solicitado ${qty} un.`);
                }
            }
            // 5. Crear Orden de Transporte (Work Order)
            const orderNumber = `OT-${Date.now().toString().slice(-6)}`;
            const isConfirmImmediate = Boolean(confirmImmediately);
            const orderStatus = isConfirmImmediate ? 'COMPLETED' : 'PENDING';
            const strat = pickingStrategy ? String(pickingStrategy).toUpperCase() : 'FIFO';
            const woRes = await tx.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes, status, source_location, target_location, completed_at, picking_strategy)
         VALUES ($1, $2, 'TRANSFER', 'HIGH', $3, $4, $5, $6, $7, $8)
         RETURNING id, order_number`, [
                tenantId,
                orderNumber,
                notes || `OT manual LT01 de ${cleanSource} a ${cleanTarget}`,
                orderStatus,
                cleanSource,
                cleanTarget,
                isConfirmImmediate ? new Date() : null,
                strat
            ]);
            const workOrderId = woRes.rows[0].id;
            // 6. Insertar líneas y, si es inmediata, mover el stock físicamente
            for (const item of items) {
                const cleanSku = String(item.sku).trim().toUpperCase();
                const cleanBatch = String(item.batch_number || 'LOTE-STD').trim().toUpperCase();
                const qty = Number(item.quantity);
                const desc = item.description || cleanSku;
                await tx.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, target_location, expected_qty, confirmed_qty, status, batch_number)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
                    workOrderId,
                    cleanSku,
                    desc,
                    cleanSource,
                    cleanTarget,
                    qty,
                    isConfirmImmediate ? qty : 0,
                    isConfirmImmediate ? 'COMPLETED' : 'PENDING',
                    cleanBatch
                ]);
                if (isConfirmImmediate) {
                    // Descontar en origen
                    const srcStockRes = await tx.query('SELECT id, total_qty, reserved_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [sourceBin.id, cleanSku, cleanBatch]);
                    const sStock = srcStockRes.rows[0];
                    const newSourceQty = Number(sStock.total_qty) - qty;
                    if (newSourceQty === 0 && Number(sStock.reserved_qty) === 0) {
                        await tx.query('DELETE FROM storage_bin_stocks WHERE id = $1', [sStock.id]);
                    }
                    else {
                        await tx.query('UPDATE storage_bin_stocks SET total_qty = $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [newSourceQty, sStock.id]);
                    }
                    // Incrementar en destino
                    const targetStockRes = await tx.query('SELECT id FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [targetBin.id, cleanSku, cleanBatch]);
                    if (targetStockRes.rows.length > 0) {
                        await tx.query('UPDATE storage_bin_stocks SET total_qty = total_qty + $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [qty, targetStockRes.rows[0].id]);
                    }
                    else {
                        await tx.query(`INSERT INTO storage_bin_stocks (tenant_id, storage_bin_id, sku, description, batch_number, total_qty, reserved_qty)
               VALUES ($1, $2, $3, $4, $5, $6, 0)`, [tenantId, targetBin.id, cleanSku, desc, cleanBatch, qty]);
                    }
                    // Registrar en Kardex
                    await tx.query(`INSERT INTO stock_kardex_movements (tenant_id, movement_type, sku, source_bin_code, target_bin_code, batch_number, quantity, user_id, reference_order_id, notes)
             VALUES ($1, 'TRANSFER_BIN', $2, $3, $4, $5, $6, $7, $8, $9)`, [tenantId, cleanSku, cleanSource, cleanTarget, cleanBatch, qty, userId, workOrderId, `OT #${orderNumber} confirmada inmediatamente en LT01`]);
                }
            }
            return {
                orderNumber,
                workOrderId,
                isConfirmImmediate
            };
        });
        res.status(201).json({
            success: true,
            orderNumber: result.orderNumber,
            orderId: result.workOrderId,
            confirmed: result.isConfirmImmediate,
            message: result.isConfirmImmediate
                ? `OT #${result.orderNumber} creada y confirmada atómicamente. Stock trasladado físicamente de ${cleanSource} a ${cleanTarget}.`
                : `OT #${result.orderNumber} creada exitosamente. Lista para confirmar en LT12.`
        });
    }
    catch (err) {
        console.error('Error creando OT en LT01:', err);
        res.status(400).json({ error: err.message || 'Error interno al generar la Orden de Transporte.' });
    }
});
// LT12: Listar OTs pendientes de confirmación (Protegido por TX LT12)
router.get('/lt12/pending-tos', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT12'), async (req, res) => {
    const tenantId = req.user.tenantId;
    if (!tenantId) {
        res.status(400).json({ error: 'Tenant requerido.' });
        return;
    }
    try {
        const ordersRes = await index_js_1.db.query(`SELECT o.id, o.order_number, o.task_type, o.priority, o.status, o.source_location, o.target_location, o.created_at, o.picking_strategy,
              json_agg(json_build_object(
                'id', ol.id,
                'sku', ol.sku,
                'description', ol.description,
                'source_location', ol.source_location,
                'target_location', ol.target_location,
                'expected_qty', ol.expected_qty,
                'confirmed_qty', ol.confirmed_qty,
                'status', ol.status
              )) as lines
       FROM work_orders o
       JOIN order_lines ol ON o.id = ol.work_order_id
       WHERE o.tenant_id = $1 AND o.status IN ('PENDING', 'IN_PROGRESS')
       GROUP BY o.id
       ORDER BY o.created_at DESC`, [tenantId]);
        res.json({
            pendingOrders: ordersRes.rows
        });
    }
    catch (err) {
        console.error('Error consultando OTs pendientes en LT12:', err);
        res.status(500).json({ error: 'Error al consultar órdenes pendientes de confirmación.' });
    }
});
// LT12: Confirmar Orden de Transporte de forma Atómica con Reabastecimiento Automático (Protegido por TX LT12)
router.post('/lt12/confirm-to/:orderId', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT12'), async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { orderId } = req.params;
    try {
        const result = await (0, index_js_1.withTransaction)(async (tx) => {
            const orderRes = await tx.query('SELECT * FROM work_orders WHERE id = $1 AND tenant_id = $2', [orderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new Error('Orden de Transporte no encontrada.');
            }
            const order = orderRes.rows[0];
            if (order.status === 'COMPLETED') {
                throw new Error(`La OT #${order.order_number} ya fue confirmada previamente.`);
            }
            const linesRes = await tx.query('SELECT * FROM order_lines WHERE work_order_id = $1', [orderId]);
            const lines = linesRes.rows;
            const binsCheckedForReplenishment = new Set();
            if (order.task_type === 'TRANSFER') {
                // Ejecutar traslado físico de cada línea
                for (const line of lines) {
                    const cleanSku = String(line.sku).trim().toUpperCase();
                    const cleanSource = String(line.source_location || order.source_location || '').trim().toUpperCase();
                    const cleanTarget = String(line.target_location || order.target_location || '').trim().toUpperCase();
                    const qty = Number(line.expected_qty);
                    const batch = 'LOTE-STD';
                    const srcBinRes = await tx.query('SELECT id, location_code, storage_type, min_capacity_units FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = $2', [tenantId, cleanSource]);
                    const tgtBinRes = await tx.query('SELECT id, location_code FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = $2', [tenantId, cleanTarget]);
                    if (srcBinRes.rows.length > 0 && tgtBinRes.rows.length > 0) {
                        const srcBin = srcBinRes.rows[0];
                        const tgtBin = tgtBinRes.rows[0];
                        // Descontar en origen
                        const sStockRes = await tx.query('SELECT id, total_qty, reserved_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2', [srcBin.id, cleanSku]);
                        if (sStockRes.rows.length > 0) {
                            const sStock = sStockRes.rows[0];
                            const newSrcQty = Math.max(0, Number(sStock.total_qty) - qty);
                            if (newSrcQty === 0 && Number(sStock.reserved_qty) === 0) {
                                await tx.query('DELETE FROM storage_bin_stocks WHERE id = $1', [sStock.id]);
                            }
                            else {
                                await tx.query('UPDATE storage_bin_stocks SET total_qty = $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [newSrcQty, sStock.id]);
                            }
                        }
                        // Incrementar en destino
                        const tStockRes = await tx.query('SELECT id FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2', [tgtBin.id, cleanSku]);
                        if (tStockRes.rows.length > 0) {
                            await tx.query('UPDATE storage_bin_stocks SET total_qty = total_qty + $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [qty, tStockRes.rows[0].id]);
                        }
                        else {
                            await tx.query(`INSERT INTO storage_bin_stocks (tenant_id, storage_bin_id, sku, description, batch_number, total_qty, reserved_qty)
                 VALUES ($1, $2, $3, $4, $5, $6, 0)`, [tenantId, tgtBin.id, cleanSku, line.description || cleanSku, batch, qty]);
                        }
                        // Kardex
                        await tx.query(`INSERT INTO stock_kardex_movements (tenant_id, movement_type, sku, source_bin_code, target_bin_code, batch_number, quantity, user_id, reference_order_id, notes)
               VALUES ($1, 'TRANSFER_BIN', $2, $3, $4, $5, $6, $7, $8, $9)`, [tenantId, cleanSku, cleanSource, cleanTarget, batch, qty, userId, orderId, `Confirmación de OT #${order.order_number} en LT12`]);
                        binsCheckedForReplenishment.add(srcBin.id);
                    }
                    await tx.query('UPDATE order_lines SET confirmed_qty = expected_qty, status = \'COMPLETED\' WHERE id = $1', [line.id]);
                }
            }
            else if (order.task_type === 'PICKING') {
                for (const line of lines) {
                    const cleanSku = String(line.sku).trim().toUpperCase();
                    const cleanSource = String(line.source_location || order.source_location || '').trim().toUpperCase();
                    const qty = Number(line.expected_qty);
                    const batch = 'LOTE-STD';
                    const srcBinRes = await tx.query('SELECT id, location_code, storage_type, min_capacity_units FROM storage_bins WHERE tenant_id = $1 AND UPPER(location_code) = $2', [tenantId, cleanSource]);
                    if (srcBinRes.rows.length > 0) {
                        const srcBin = srcBinRes.rows[0];
                        const sStockRes = await tx.query('SELECT id, total_qty, reserved_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2', [srcBin.id, cleanSku]);
                        if (sStockRes.rows.length > 0) {
                            const sStock = sStockRes.rows[0];
                            const newSrcQty = Math.max(0, Number(sStock.total_qty) - qty);
                            if (newSrcQty === 0 && Number(sStock.reserved_qty) === 0) {
                                await tx.query('DELETE FROM storage_bin_stocks WHERE id = $1', [sStock.id]);
                            }
                            else {
                                await tx.query('UPDATE storage_bin_stocks SET total_qty = $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [newSrcQty, sStock.id]);
                            }
                        }
                        await tx.query(`INSERT INTO stock_kardex_movements (tenant_id, movement_type, sku, source_bin_code, target_bin_code, batch_number, quantity, user_id, reference_order_id, notes)
               VALUES ($1, 'PICKING', $2, $3, 'EXPEDICION', $4, $5, $6, $7, $8)`, [tenantId, cleanSku, cleanSource, batch, qty, userId, orderId, `Confirmación de Picking OT #${order.order_number} en LT12`]);
                        binsCheckedForReplenishment.add(srcBin.id);
                    }
                    await tx.query('UPDATE order_lines SET confirmed_qty = expected_qty, status = \'COMPLETED\' WHERE id = $1', [line.id]);
                }
            }
            await tx.query('UPDATE work_orders SET status = \'COMPLETED\', completed_at = CURRENT_TIMESTAMP WHERE id = $1', [orderId]);
            // Disparador de Reabastecimiento Automático (Replenishment Trigger)
            let autoReplenishmentTriggered = false;
            for (const binId of binsCheckedForReplenishment) {
                const binInfoRes = await tx.query('SELECT id, location_code, storage_type, min_capacity_units FROM storage_bins WHERE id = $1', [binId]);
                if (binInfoRes.rows.length > 0) {
                    const bInfo = binInfoRes.rows[0];
                    if (bInfo.storage_type === 'RACK_PICKING') {
                        const sumRes = await tx.query('SELECT COALESCE(SUM(total_qty), 0) as total FROM storage_bin_stocks WHERE storage_bin_id = $1', [binId]);
                        const currentTotal = Number(sumRes.rows[0]?.total || 0);
                        const minThreshold = Number(bInfo.min_capacity_units || 10);
                        if (currentTotal < minThreshold) {
                            // Buscar stock disponible en otras ubicaciones generales/pulmón
                            const repCandidateRes = await tx.query(`SELECT s.sku, s.description, b.location_code, (s.total_qty - s.reserved_qty) as avail
                 FROM storage_bin_stocks s
                 JOIN storage_bins b ON s.storage_bin_id = b.id
                 WHERE s.tenant_id = $1 AND b.id != $2 AND (s.total_qty - s.reserved_qty) > 10
                 ORDER BY s.total_qty DESC LIMIT 1`, [tenantId, binId]);
                            if (repCandidateRes.rows.length > 0) {
                                const repCand = repCandidateRes.rows[0];
                                const repOrderNum = `REP-${Date.now().toString().slice(-6)}`;
                                const repWo = await tx.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, notes, status, source_location, target_location)
                   VALUES ($1, $2, 'TRANSFER', 'HIGH', $3, 'PENDING', $4, $5)
                   RETURNING id`, [tenantId, repOrderNum, `Reabastecimiento automático disparado por stock bajo (${currentTotal} un.) en ${bInfo.location_code}`, repCand.location_code, bInfo.location_code]);
                                await tx.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, target_location, expected_qty, status)
                   VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')`, [repWo.rows[0].id, repCand.sku, repCand.description || repCand.sku, repCand.location_code, bInfo.location_code, 20]);
                                autoReplenishmentTriggered = true;
                            }
                        }
                    }
                }
            }
            return {
                orderNumber: order.order_number,
                autoReplenishmentTriggered
            };
        });
        if (tenantId) {
            (0, telemetry_routes_js_1.evaluateWorkforceOnTaskCompletion)(tenantId, userId).catch(err => {
                console.warn('Error en telemetría post-confirmación LT12:', err);
            });
        }
        res.json({
            success: true,
            message: `OT #${result.orderNumber} confirmada exitosamente en LT12. El stock se actualizó físicamente de forma atómica.${result.autoReplenishmentTriggered ? ' Se generó automáticamente una orden de reabastecimiento para reposición de picking.' : ''}`
        });
    }
    catch (err) {
        console.error('Error confirmando OT en LT12:', err);
        res.status(400).json({ error: err.message || 'Error confirmando Orden de Transporte.' });
    }
});
// =========================================================================
// LT03 - CREAR OT PARA ENTREGA DE SALIDA (CON ESTRATEGIA DE PICKING SELECTIVA)
// =========================================================================
router.get('/lt03/pending-deliveries', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT03'), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const ordersRes = await index_js_1.db.query(`SELECT o.id, o.order_number, o.task_type, o.priority, o.status, o.created_at, o.notes, o.target_location,
              (SELECT COUNT(*) FROM order_lines WHERE work_order_id = o.id) as total_lines,
              (SELECT COALESCE(SUM(expected_qty), 0) FROM order_lines WHERE work_order_id = o.id) as total_units
       FROM work_orders o
       WHERE o.tenant_id = $1 AND o.task_type = 'PICKING' AND o.status = 'PENDING'
       ORDER BY CASE o.priority WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END, o.created_at ASC`, [tenantId]);
        // Obtener estrategia configurada en el tenant
        const tRes = await index_js_1.db.query('SELECT settings, picking_strategy FROM tenants WHERE id = $1', [tenantId]);
        const activeStrategy = tRes.rows[0]?.picking_strategy || tRes.rows[0]?.settings?.picking_strategy || 'FIFO';
        res.json({
            pendingDeliveries: ordersRes.rows,
            activeTenantStrategy: activeStrategy,
            availableStrategies: Object.values(pickingStrategy_js_1.PICKING_STRATEGIES)
        });
    }
    catch (err) {
        res.status(500).json({ error: 'Error consultando entregas pendientes de OT en LT03.' });
    }
});
router.post('/lt03/create-picking-to', auth_js_1.authMiddleware, (0, sapAuth_js_1.requireSapTransaction)('LT03'), async (req, res) => {
    const tenantId = req.user.tenantId;
    const { orderId, pickingStrategy, notes } = req.body;
    if (!orderId) {
        res.status(400).json({ error: 'Debe especificar el ID del pedido a procesar en LT03.' });
        return;
    }
    const selectedStrategy = pickingStrategy && pickingStrategy_js_1.PICKING_STRATEGIES[String(pickingStrategy).toUpperCase()]
        ? String(pickingStrategy).toUpperCase()
        : 'FIFO';
    try {
        const result = await (0, index_js_1.withTransaction)(async (tx) => {
            const orderRes = await tx.query('SELECT * FROM work_orders WHERE id = $1 AND tenant_id = $2', [orderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new Error('Pedido no encontrado.');
            }
            const order = orderRes.rows[0];
            if (order.status !== 'PENDING') {
                throw new Error(`El pedido #${order.order_number} ya se encuentra en estado ${order.status}.`);
            }
            // Obtener líneas del pedido
            const linesRes = await tx.query('SELECT * FROM order_lines WHERE work_order_id = $1', [orderId]);
            const lines = linesRes.rows;
            // Para cada línea, sugerir o asignar la ubicación según la estrategia de picking elegida
            const orderByClause = (0, pickingStrategy_js_1.getPickingStrategySqlOrderBy)(selectedStrategy);
            for (const line of lines) {
                const cleanSku = String(line.sku).trim().toUpperCase();
                // Buscar la mejor coordenada física disponible según la estrategia
                const bestBinRes = await tx.query(`SELECT b.location_code, s.batch_number, s.expiry_date, (s.total_qty - s.reserved_qty) as avail
           FROM storage_bin_stocks s
           JOIN storage_bins b ON s.storage_bin_id = b.id
           WHERE s.tenant_id = $1 AND s.sku = $2 AND (s.total_qty - s.reserved_qty) > 0 AND b.is_picking_blocked = false
           ORDER BY ${orderByClause}
           LIMIT 1`, [tenantId, cleanSku]);
                if (bestBinRes.rows.length > 0) {
                    const best = bestBinRes.rows[0];
                    await tx.query(`UPDATE order_lines
             SET source_location = $1, notes = COALESCE(notes, '') || $2
             WHERE id = $3`, [best.location_code, ` [Estrategia ${selectedStrategy}: Lote ${best.batch_number || 'STD'}]`, line.id]);
                }
            }
            // Actualizar orden con la estrategia de picking aplicada
            await tx.query(`UPDATE work_orders
         SET picking_strategy = $1, notes = COALESCE(notes, '') || $2
         WHERE id = $3`, [selectedStrategy, notes ? ` - ${notes}` : ` (OT generada vía LT03 con estrategia ${selectedStrategy})`, orderId]);
            return {
                orderNumber: order.order_number,
                strategy: selectedStrategy
            };
        });
        res.json({
            success: true,
            message: `OT para Entrega de Salida #${result.orderNumber} configurada exitosamente aplicando estrategia [${result.strategy}].`,
            orderNumber: result.orderNumber,
            pickingStrategy: result.strategy
        });
    }
    catch (err) {
        console.error('Error generando OT de picking en LT03:', err);
        res.status(400).json({ error: err.message || 'Error al procesar LT03.' });
    }
});
exports.default = router;
