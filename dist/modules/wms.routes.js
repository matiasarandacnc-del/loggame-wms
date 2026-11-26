"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const sapAuth_js_1 = require("../middleware/sapAuth.js");
const router = (0, express_1.Router)();
// Middleware de autenticación y verificación de suscripción al módulo WMS
router.use(auth_js_1.authMiddleware, async (req, res, next) => {
    const user = req.user;
    if (!user) {
        res.status(401).json({ error: 'No autorizado.' });
        return;
    }
    // Superadmin siempre tiene acceso para soporte y auditoría
    if (user.role === 'SUPERADMIN') {
        next();
        return;
    }
    // Verificar si la empresa tiene habilitado el módulo de Stock WMS
    try {
        const tenantRes = await index_js_1.db.query('SELECT has_wms_stock_module, business_name FROM tenants WHERE id = $1', [user.tenantId]);
        if (tenantRes.rows.length === 0 || !tenantRes.rows[0].has_wms_stock_module) {
            res.status(403).json({
                error: 'MÓDULO NO HABILITADO: La gestión de Almacén, Stock y Ubicaciones WMS no está activa para su empresa. Solicite el alta a su administrador del sistema.',
                code: 'WMS_STOCK_MODULE_NOT_SUBSCRIBED'
            });
            return;
        }
        next();
    }
    catch (err) {
        res.status(500).json({ error: 'Error verificando suscripción al módulo WMS.' });
    }
});
async function getEffectiveTenantId(req) {
    let tenantId = req.user?.tenantId || req.query?.tenantId || req.body?.tenantId;
    if (!tenantId) {
        const tRes = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
        if (tRes.rows.length > 0)
            tenantId = tRes.rows[0].id;
    }
    return tenantId;
}
// 1. Listado de Ubicaciones con Conteo de Stock (Grilla Maestra)
router.get('/bins', async (req, res) => {
    const tenantId = await getEffectiveTenantId(req);
    const { q, type, blocked, picking_eligible } = req.query;
    try {
        let sql = `
      SELECT b.id, b.location_code, b.picking_sort_order, b.storage_type,
             b.storage_section, b.bin_type, b.max_weight_kg, b.max_capacity_units,
             b.is_putaway_blocked, b.is_picking_blocked, b.block_reason,
             b.allow_mixed_storage, b.exclude_from_picking_ot, b.notes,
             b.aisle_tag_code, b.aisle_tag_image, b.aisle_tag_name,
             b.updated_at,
             COALESCE(SUM(s.total_qty), 0) as total_stock_qty,
             COALESCE(SUM(s.reserved_qty), 0) as total_reserved_qty,
             COALESCE(SUM(s.total_qty - s.reserved_qty), 0) as total_available_qty,
             COUNT(DISTINCT s.sku) as sku_count
      FROM storage_bins b
      LEFT JOIN storage_bin_stocks s ON b.id = s.storage_bin_id
      WHERE b.tenant_id = $1
    `;
        const params = [tenantId];
        if (q) {
            params.push(`%${String(q).trim()}%`);
            sql += ` AND (b.location_code ILIKE $${params.length} OR b.storage_section ILIKE $${params.length} OR EXISTS (SELECT 1 FROM storage_bin_stocks sub WHERE sub.storage_bin_id = b.id AND (sub.sku ILIKE $${params.length} OR sub.description ILIKE $${params.length})))`;
        }
        if (type) {
            params.push(type);
            sql += ` AND b.storage_type = $${params.length}`;
        }
        if (blocked === 'true') {
            sql += ` AND (b.is_putaway_blocked = true OR b.is_picking_blocked = true)`;
        }
        if (picking_eligible === 'true') {
            sql += ` AND b.is_picking_blocked = false AND b.exclude_from_picking_ot = false`;
        }
        sql += ` GROUP BY b.id ORDER BY b.picking_sort_order ASC, b.location_code ASC`;
        const result = await index_js_1.db.query(sql, params);
        res.json(result.rows);
    }
    catch (err) {
        console.error('Error al listar ubicaciones:', err);
        res.status(500).json({ error: 'Error al consultar las ubicaciones de almacén.' });
    }
});
// 2. Detalle Completo de una Ubicación (Simulador SAP LS02)
router.get('/bins/:id', async (req, res) => {
    const { id } = req.params;
    const tenantId = await getEffectiveTenantId(req);
    try {
        // Buscar la ubicación por ID o por Código
        const binRes = await index_js_1.db.query(`SELECT * FROM storage_bins WHERE (id::text = $1 OR location_code = $1) AND tenant_id = $2`, [id, tenantId]);
        if (binRes.rows.length === 0) {
            res.status(404).json({ error: 'Ubicación no encontrada.' });
            return;
        }
        const bin = binRes.rows[0];
        // Obtener las existencias (quants) en esta posición
        const stockRes = await index_js_1.db.query(`SELECT id, sku, description, batch_number, expiry_date,
              total_qty, reserved_qty, (total_qty - reserved_qty) as available_qty,
              last_movement_at
       FROM storage_bin_stocks
       WHERE storage_bin_id = $1
       ORDER BY sku ASC, batch_number ASC`, [bin.id]);
        // Obtener los últimos 10 movimientos de Kardex en esta posición
        const kardexRes = await index_js_1.db.query(`SELECT k.*, u.full_name as user_name
       FROM stock_kardex_movements k
       LEFT JOIN users u ON k.user_id = u.id
       WHERE k.tenant_id = $1 AND (k.source_bin_code = $2 OR k.target_bin_code = $2)
       ORDER BY k.created_at DESC
       LIMIT 10`, [tenantId, bin.location_code]);
        res.json({
            bin,
            stocks: stockRes.rows,
            recentMovements: kardexRes.rows
        });
    }
    catch (err) {
        console.error('Error al obtener detalle LS02:', err);
        res.status(500).json({ error: 'Error al consultar datos de la ubicación.' });
    }
});
// 3. Crear Nueva Ubicación
router.post('/bins', async (req, res) => {
    const tenantId = await getEffectiveTenantId(req);
    const { location_code, picking_sort_order, storage_type, storage_section, bin_type, max_weight_kg, max_capacity_units, allow_mixed_storage, exclude_from_picking_ot, notes, aisle_tag_code, aisle_tag_image, aisle_tag_name } = req.body;
    if (!location_code || typeof location_code !== 'string') {
        res.status(400).json({ error: 'Debe ingresar el código de la ubicación (ej. 01-01-01).' });
        return;
    }
    const cleanCode = location_code.trim().toUpperCase();
    const sortOrder = Number(picking_sort_order) || 9999;
    const isMixed = allow_mixed_storage !== undefined ? Boolean(allow_mixed_storage) : true;
    const isExcludePicking = exclude_from_picking_ot !== undefined ? Boolean(exclude_from_picking_ot) : false;
    try {
        const existing = await index_js_1.db.query('SELECT id FROM storage_bins WHERE tenant_id = $1 AND location_code = $2', [tenantId, cleanCode]);
        if (existing.rows.length > 0) {
            res.status(400).json({ error: `La ubicación "${cleanCode}" ya existe en este almacén.` });
            return;
        }
        const insRes = await index_js_1.db.query(`INSERT INTO storage_bins (
         tenant_id, location_code, picking_sort_order, storage_type, storage_section,
         bin_type, max_weight_kg, max_capacity_units, allow_mixed_storage, exclude_from_picking_ot, notes,
         aisle_tag_code, aisle_tag_image, aisle_tag_name
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`, [
            tenantId,
            cleanCode,
            sortOrder,
            storage_type || 'RACK_PICKING',
            storage_section || 'GENERAL',
            bin_type || 'PALLET_STD',
            Number(max_weight_kg) || 1000,
            Number(max_capacity_units) || 100,
            isMixed,
            isExcludePicking,
            notes || null,
            aisle_tag_code ? String(aisle_tag_code).trim().toUpperCase() : null,
            aisle_tag_image ? String(aisle_tag_image).trim() : null,
            aisle_tag_name ? String(aisle_tag_name).trim() : null
        ]);
        res.status(201).json(insRes.rows[0]);
    }
    catch (err) {
        console.error('Error al crear ubicación:', err);
        res.status(500).json({ error: 'Error al guardar la nueva ubicación.' });
    }
});
// 4. Modificar Ubicación (Simulador SAP LS02 / LS02N)
router.put('/bins/:id', (0, sapAuth_js_1.requireSapTransaction)('LS02N'), async (req, res) => {
    const { id } = req.params;
    const tenantId = await getEffectiveTenantId(req);
    const { picking_sort_order, storage_type, storage_section, bin_type, max_weight_kg, max_capacity_units, is_putaway_blocked, is_picking_blocked, allow_mixed_storage, exclude_from_picking_ot, block_reason, notes, aisle_tag_code, aisle_tag_image, aisle_tag_name } = req.body;
    try {
        const checkRes = await index_js_1.db.query('SELECT id, location_code FROM storage_bins WHERE (id::text = $1 OR location_code = $1) AND tenant_id = $2', [id, tenantId]);
        if (checkRes.rows.length === 0) {
            res.status(404).json({ error: 'Ubicación no encontrada.' });
            return;
        }
        const realId = checkRes.rows[0].id;
        // Si se pasa a Monoproducto (allow_mixed_storage = false), verificar si ya tiene más de 1 SKU
        if (allow_mixed_storage === false) {
            const skuCountRes = await index_js_1.db.query('SELECT COUNT(DISTINCT sku) as count FROM storage_bin_stocks WHERE storage_bin_id = $1 AND total_qty > 0', [id]);
            const skuCount = Number(skuCountRes.rows[0]?.count || 0);
            if (skuCount > 1) {
                res.status(400).json({
                    error: `No se puede configurar como Monoproducto: La ubicación contiene actualmente ${skuCount} productos distintos en stock. Reubique o ajuste los productos antes de restringirla a monoproducto.`
                });
                return;
            }
        }
        const updRes = await index_js_1.db.query(`UPDATE storage_bins
       SET picking_sort_order = COALESCE($1, picking_sort_order),
           storage_type = COALESCE($2, storage_type),
           storage_section = COALESCE($3, storage_section),
           bin_type = COALESCE($4, bin_type),
           max_weight_kg = COALESCE($5, max_weight_kg),
           max_capacity_units = COALESCE($6, max_capacity_units),
           is_putaway_blocked = COALESCE($7, is_putaway_blocked),
           is_picking_blocked = COALESCE($8, is_picking_blocked),
           allow_mixed_storage = COALESCE($9, allow_mixed_storage),
           exclude_from_picking_ot = COALESCE($10, exclude_from_picking_ot),
           block_reason = $11,
           notes = $12,
           aisle_tag_code = CASE WHEN $13 = '__KEEP__' THEN aisle_tag_code ELSE $13 END,
           aisle_tag_image = CASE WHEN $14 = '__KEEP__' THEN aisle_tag_image ELSE $14 END,
           aisle_tag_name = CASE WHEN $15 = '__KEEP__' THEN aisle_tag_name ELSE $15 END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $16 AND tenant_id = $17
       RETURNING *`, [
            picking_sort_order !== undefined ? Number(picking_sort_order) : null,
            storage_type || null,
            storage_section || null,
            bin_type || null,
            max_weight_kg !== undefined ? Number(max_weight_kg) : null,
            max_capacity_units !== undefined ? Number(max_capacity_units) : null,
            is_putaway_blocked !== undefined ? Boolean(is_putaway_blocked) : null,
            is_picking_blocked !== undefined ? Boolean(is_picking_blocked) : null,
            allow_mixed_storage !== undefined ? Boolean(allow_mixed_storage) : null,
            exclude_from_picking_ot !== undefined ? Boolean(exclude_from_picking_ot) : null,
            block_reason || null,
            notes || null,
            aisle_tag_code !== undefined ? (aisle_tag_code ? String(aisle_tag_code).trim().toUpperCase() : null) : '__KEEP__',
            aisle_tag_image !== undefined ? (aisle_tag_image ? String(aisle_tag_image).trim() : null) : '__KEEP__',
            aisle_tag_name !== undefined ? (aisle_tag_name ? String(aisle_tag_name).trim() : null) : '__KEEP__',
            realId,
            tenantId
        ]);
        res.json(updRes.rows[0]);
    }
    catch (err) {
        console.error('Error al actualizar ubicación:', err);
        res.status(500).json({ error: 'Error al actualizar la ubicación.' });
    }
});
// 5. Eliminar Ubicación (Solo si no contiene existencias)
router.delete('/bins/:id', (0, sapAuth_js_1.requireSapTransaction)('LS02N'), async (req, res) => {
    const { id } = req.params;
    const tenantId = await getEffectiveTenantId(req);
    try {
        const checkStock = await index_js_1.db.query('SELECT SUM(total_qty) as total FROM storage_bin_stocks WHERE storage_bin_id = $1', [id]);
        const totalInBin = Number(checkStock.rows[0]?.total || 0);
        if (totalInBin > 0) {
            res.status(400).json({
                error: `No se puede eliminar la ubicación porque contiene ${totalInBin} unidades en stock. Realice un traslado o ajuste a cero primero.`
            });
            return;
        }
        await index_js_1.db.query('DELETE FROM storage_bins WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
        res.json({ success: true, message: 'Ubicación eliminada con éxito.' });
    }
    catch (err) {
        console.error('Error al eliminar ubicación:', err);
        res.status(500).json({ error: 'Error al eliminar ubicación.' });
    }
});
// 6. Carga Masiva de Ubicaciones (Importación estilo Excel: Ubicación y Orden Picking)
router.post('/bins/bulk', (0, sapAuth_js_1.requireSapTransaction)('LS02N'), async (req, res) => {
    const tenantId = await getEffectiveTenantId(req);
    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'Debe enviar un arreglo de ubicaciones para importar.' });
        return;
    }
    try {
        let createdCount = 0;
        let updatedCount = 0;
        for (const r of rows) {
            const code = String(r.location_code || r.codigo || r.ubicacion || '').trim().toUpperCase();
            if (!code)
                continue;
            const pickOrder = Number(r.picking_sort_order || r.orden_picking || r.orden || 9999);
            const stType = String(r.storage_type || r.tipo || 'RACK_PICKING').trim().toUpperCase();
            const sec = String(r.storage_section || r.seccion || 'GENERAL').trim().toUpperCase();
            const tagCode = String(r.aisle_tag_code || r.tag_pasillo || r.tag || '').trim().toUpperCase() || null;
            const tagImg = String(r.aisle_tag_image || r.tag_imagen || r.tag_dibujo || r.dibujo || r.imagen || '').trim() || null;
            const tagName = String(r.aisle_tag_name || r.tag_nombre || r.nombre_tag || '').trim() || null;
            const existing = await index_js_1.db.query('SELECT id FROM storage_bins WHERE tenant_id = $1 AND location_code = $2', [tenantId, code]);
            if (existing.rows.length > 0) {
                await index_js_1.db.query(`UPDATE storage_bins
           SET picking_sort_order = $1, storage_type = $2, storage_section = $3,
               aisle_tag_code = COALESCE($4, aisle_tag_code),
               aisle_tag_image = COALESCE($5, aisle_tag_image),
               aisle_tag_name = COALESCE($6, aisle_tag_name),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $7`, [pickOrder, stType, sec, tagCode, tagImg, tagName, existing.rows[0].id]);
                updatedCount++;
            }
            else {
                await index_js_1.db.query(`INSERT INTO storage_bins (tenant_id, location_code, picking_sort_order, storage_type, storage_section, aisle_tag_code, aisle_tag_image, aisle_tag_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [tenantId, code, pickOrder, stType, sec, tagCode, tagImg, tagName]);
                createdCount++;
            }
        }
        res.json({
            success: true,
            createdCount,
            updatedCount,
            totalProcessed: createdCount + updatedCount
        });
    }
    catch (err) {
        console.error('Error en carga masiva de ubicaciones:', err);
        res.status(500).json({ error: 'Error al procesar la importación masiva de ubicaciones.' });
    }
});
// 7. Ajuste de Stock en Ubicación Atómico (Conteo Físico / Inventario - Protegido por TX LS02N, MIGO o LS24)
router.post('/stock/adjust', (0, sapAuth_js_1.requireSapTransaction)(['LS02N', 'MIGO', 'LS24']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { storage_bin_id, sku, description, batch_number, new_qty, reason } = req.body;
    if (!storage_bin_id || !sku || new_qty === undefined) {
        res.status(400).json({ error: 'Faltan parámetros obligatorios (Ubicación, SKU, Cantidad).' });
        return;
    }
    const cleanSku = String(sku).trim().toUpperCase();
    const cleanBatch = String(batch_number || 'LOTE-STD').trim().toUpperCase();
    const targetQty = Math.max(0, Number(new_qty));
    try {
        const result = await (0, index_js_1.withTransaction)(async (tx) => {
            const binRes = await tx.query('SELECT id, location_code, allow_mixed_storage FROM storage_bins WHERE id = $1 AND tenant_id = $2', [storage_bin_id, tenantId]);
            if (binRes.rows.length === 0) {
                throw new Error('Ubicación no encontrada.');
            }
            const bin = binRes.rows[0];
            const binCode = bin.location_code;
            // Validación Monoproducto
            if (bin.allow_mixed_storage === false && targetQty > 0) {
                const otherSkuRes = await tx.query('SELECT sku, total_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku != $2 AND total_qty > 0 LIMIT 1', [storage_bin_id, cleanSku]);
                if (otherSkuRes.rows.length > 0) {
                    throw new Error(`Ubicación Monoproducto: La posición "${binCode}" no admite multiproducto (solo 1 SKU). Actualmente contiene stock del SKU "${otherSkuRes.rows[0].sku}".`);
                }
            }
            // Obtener stock actual previo
            const currentStockRes = await tx.query('SELECT id, total_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [storage_bin_id, cleanSku, cleanBatch]);
            const prevQty = currentStockRes.rows.length > 0 ? Number(currentStockRes.rows[0].total_qty) : 0;
            const diffQty = targetQty - prevQty;
            if (currentStockRes.rows.length > 0) {
                if (targetQty === 0) {
                    await tx.query('DELETE FROM storage_bin_stocks WHERE id = $1', [currentStockRes.rows[0].id]);
                }
                else {
                    await tx.query(`UPDATE storage_bin_stocks
             SET total_qty = $1, description = COALESCE($2, description), last_movement_at = CURRENT_TIMESTAMP
             WHERE id = $3`, [targetQty, description || null, currentStockRes.rows[0].id]);
                }
            }
            else if (targetQty > 0) {
                await tx.query(`INSERT INTO storage_bin_stocks (
             tenant_id, storage_bin_id, sku, description, batch_number, total_qty, reserved_qty
           )
           VALUES ($1, $2, $3, $4, $5, $6, 0)`, [tenantId, storage_bin_id, cleanSku, description || 'Artículo de Inventario', cleanBatch, targetQty]);
            }
            // Registrar en Kardex
            await tx.query(`INSERT INTO stock_kardex_movements (
           tenant_id, movement_type, sku, target_bin_code, batch_number, quantity, user_id, notes
         )
         VALUES ($1, 'INVENTORY_ADJUST', $2, $3, $4, $5, $6, $7)`, [
                tenantId,
                cleanSku,
                binCode,
                cleanBatch,
                diffQty,
                userId,
                reason || `Ajuste manual de inventario: antes ${prevQty}, nuevo ${targetQty}`
            ]);
            return {
                binCode,
                prevQty,
                targetQty,
                diffQty
            };
        });
        res.json({
            success: true,
            sku: cleanSku,
            location_code: result.binCode,
            previous_qty: result.prevQty,
            new_qty: result.targetQty,
            difference: result.diffQty
        });
    }
    catch (err) {
        console.error('Error en ajuste de stock:', err);
        res.status(400).json({ error: err.message || 'Error al registrar el ajuste de stock.' });
    }
});
// 8. Traslado Interno de Stock entre Ubicaciones Atómico (Protegido por TX LT01 o MIGO)
router.post('/stock/transfer', (0, sapAuth_js_1.requireSapTransaction)(['LT01', 'MIGO']), async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { source_bin_id, target_bin_id, sku, batch_number, quantity, notes } = req.body;
    const qty = Number(quantity);
    if (!source_bin_id || !target_bin_id || !sku || !qty || qty <= 0) {
        res.status(400).json({ error: 'Parámetros inválidos para traslado de stock.' });
        return;
    }
    if (source_bin_id === target_bin_id) {
        res.status(400).json({ error: 'La ubicación origen y destino no pueden ser iguales.' });
        return;
    }
    const cleanSku = String(sku).trim().toUpperCase();
    const cleanBatch = String(batch_number || 'LOTE-STD').trim().toUpperCase();
    try {
        const result = await (0, index_js_1.withTransaction)(async (tx) => {
            // Validar ubicación origen
            const sourceBinRes = await tx.query('SELECT id, location_code, is_picking_blocked, block_reason FROM storage_bins WHERE id = $1 AND tenant_id = $2', [source_bin_id, tenantId]);
            if (sourceBinRes.rows.length === 0) {
                throw new Error('Ubicación origen no encontrada.');
            }
            const sourceBin = sourceBinRes.rows[0];
            if (sourceBin.is_picking_blocked) {
                throw new Error(`La ubicación origen "${sourceBin.location_code}" tiene Bloqueo de Salida: ${sourceBin.block_reason || 'Sin motivo especificado'}`);
            }
            // Validar ubicación destino
            const targetBinRes = await tx.query('SELECT id, location_code, is_putaway_blocked, block_reason, allow_mixed_storage FROM storage_bins WHERE id = $1 AND tenant_id = $2', [target_bin_id, tenantId]);
            if (targetBinRes.rows.length === 0) {
                throw new Error('Ubicación destino no encontrada.');
            }
            const targetBin = targetBinRes.rows[0];
            if (targetBin.is_putaway_blocked) {
                throw new Error(`La ubicación destino "${targetBin.location_code}" tiene Bloqueo de Entrada: ${targetBin.block_reason || 'Sin motivo especificado'}`);
            }
            // Validación Monoproducto en destino
            if (targetBin.allow_mixed_storage === false) {
                const otherSkuTargetRes = await tx.query('SELECT sku, total_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku != $2 AND total_qty > 0 LIMIT 1', [target_bin_id, cleanSku]);
                if (otherSkuTargetRes.rows.length > 0) {
                    throw new Error(`Ubicación Destino Monoproducto: La posición destino "${targetBin.location_code}" está configurada solo para 1 SKU a la vez, y ya posee existencias de "${otherSkuTargetRes.rows[0].sku}".`);
                }
            }
            // Verificar stock disponible en origen
            const sourceStockRes = await tx.query('SELECT id, description, total_qty, reserved_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [source_bin_id, cleanSku, cleanBatch]);
            if (sourceStockRes.rows.length === 0) {
                throw new Error(`No hay stock de "${cleanSku}" (Lote: ${cleanBatch}) en la ubicación origen.`);
            }
            const sStock = sourceStockRes.rows[0];
            const available = Number(sStock.total_qty) - Number(sStock.reserved_qty);
            if (available < qty) {
                throw new Error(`Stock insuficiente para trasladar: disponible ${available} un., solicitado ${qty} un.`);
            }
            // Descontar en origen
            const newSourceQty = Number(sStock.total_qty) - qty;
            if (newSourceQty === 0 && Number(sStock.reserved_qty) === 0) {
                await tx.query('DELETE FROM storage_bin_stocks WHERE id = $1', [sStock.id]);
            }
            else {
                await tx.query('UPDATE storage_bin_stocks SET total_qty = $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [newSourceQty, sStock.id]);
            }
            // Incrementar en destino
            const targetStockRes = await tx.query('SELECT id, total_qty FROM storage_bin_stocks WHERE storage_bin_id = $1 AND sku = $2 AND batch_number = $3', [target_bin_id, cleanSku, cleanBatch]);
            if (targetStockRes.rows.length > 0) {
                await tx.query('UPDATE storage_bin_stocks SET total_qty = total_qty + $1, last_movement_at = CURRENT_TIMESTAMP WHERE id = $2', [qty, targetStockRes.rows[0].id]);
            }
            else {
                await tx.query(`INSERT INTO storage_bin_stocks (
             tenant_id, storage_bin_id, sku, description, batch_number, total_qty, reserved_qty
           )
           VALUES ($1, $2, $3, $4, $5, $6, 0)`, [tenantId, target_bin_id, cleanSku, sStock.description, cleanBatch, qty]);
            }
            // Registrar en Kardex
            await tx.query(`INSERT INTO stock_kardex_movements (
           tenant_id, movement_type, sku, source_bin_code, target_bin_code, batch_number, quantity, user_id, notes
         )
         VALUES ($1, 'TRANSFER_BIN', $2, $3, $4, $5, $6, $7, $8)`, [
                tenantId,
                cleanSku,
                sourceBin.location_code,
                targetBin.location_code,
                cleanBatch,
                qty,
                userId,
                notes || `Traslado interno de ${qty} un. de ${sourceBin.location_code} a ${targetBin.location_code}`
            ]);
            return {
                sourceCode: sourceBin.location_code,
                targetCode: targetBin.location_code
            };
        });
        res.json({
            success: true,
            sku: cleanSku,
            from: result.sourceCode,
            to: result.targetCode,
            quantity: qty
        });
    }
    catch (err) {
        console.error('Error en traslado interno:', err);
        res.status(400).json({ error: err.message || 'Error al realizar el traslado interno.' });
    }
});
// 9. Historial General de Kardex (Trazabilidad)
router.get('/kardex', async (req, res) => {
    const tenantId = req.user.tenantId || req.query.tenantId;
    const { sku, bin, limit } = req.query;
    try {
        let sql = `
      SELECT k.*, u.full_name as user_name
      FROM stock_kardex_movements k
      LEFT JOIN users u ON k.user_id = u.id
      WHERE k.tenant_id = $1
    `;
        const params = [tenantId];
        if (sku) {
            params.push(`%${String(sku).trim()}%`);
            sql += ` AND k.sku ILIKE $${params.length}`;
        }
        if (bin) {
            params.push(String(bin).trim().toUpperCase());
            sql += ` AND (k.source_bin_code = $${params.length} OR k.target_bin_code = $${params.length})`;
        }
        params.push(Math.min(200, Number(limit) || 50));
        sql += ` ORDER BY k.created_at DESC LIMIT $${params.length}`;
        const result = await index_js_1.db.query(sql, params);
        res.json(result.rows);
    }
    catch (err) {
        console.error('Error al obtener kardex:', err);
        res.status(500).json({ error: 'Error al consultar historial de kardex.' });
    }
});
exports.default = router;
