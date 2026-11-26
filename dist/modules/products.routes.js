"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const router = (0, express_1.Router)();
// =========================================================================
// 1. LISTAR PRODUCTOS CON STOCK ACTUAL Y RESUMEN DE LOTES
// =========================================================================
router.get('/', auth_js_1.authMiddleware, async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const { q, category, hasExpiration, pickingStrategy } = req.query;
        let sql = `
      SELECT p.*,
             COALESCE(SUM(s.total_qty), 0)::NUMERIC as current_stock_units,
             COUNT(DISTINCT s.batch_number) as active_batches_count,
             COUNT(DISTINCT s.storage_bin_id) as storage_bins_count
      FROM master_products p
      LEFT JOIN storage_bin_stocks s ON p.sku = s.sku AND p.tenant_id = s.tenant_id
      WHERE p.tenant_id = $1
    `;
        const params = [tenantId];
        if (q) {
            params.push(`%${String(q).trim()}%`);
            sql += ` AND (p.sku ILIKE $${params.length} OR p.description ILIKE $${params.length})`;
        }
        if (category) {
            params.push(category);
            sql += ` AND p.category = $${params.length}`;
        }
        if (hasExpiration !== undefined && hasExpiration !== '') {
            params.push(hasExpiration === 'true');
            sql += ` AND p.has_expiration_date = $${params.length}`;
        }
        if (pickingStrategy) {
            params.push(pickingStrategy);
            sql += ` AND p.picking_strategy = $${params.length}`;
        }
        sql += `
      GROUP BY p.id
      ORDER BY p.has_expiration_date DESC, p.sku ASC
    `;
        const result = await index_js_1.db.query(sql, params);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error listando productos:', error);
        res.status(500).json({ error: 'Error al obtener catálogo de productos.' });
    }
});
// =========================================================================
// 2. MÉTRICAS GENERALES DEL MAESTRO DE MATERIALES
// =========================================================================
router.get('/stats', auth_js_1.authMiddleware, async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const statsRes = await index_js_1.db.query(`SELECT 
         COUNT(*) as total_products,
         COUNT(*) FILTER (WHERE has_expiration_date = true) as perishable_products,
         COUNT(*) FILTER (WHERE batch_management_required = true) as batch_managed_products,
         COUNT(*) FILTER (WHERE picking_strategy = 'FEFO') as fefo_products,
         COUNT(*) FILTER (WHERE picking_strategy = 'FIFO') as fifo_products
       FROM master_products
       WHERE tenant_id = $1 AND is_active = true`, [tenantId]);
        const totalStockRes = await index_js_1.db.query(`SELECT COALESCE(SUM(total_qty), 0) as total_stock_units,
              COUNT(DISTINCT sku) as active_skus_in_stock
       FROM storage_bin_stocks
       WHERE tenant_id = $1`, [tenantId]);
        res.json({
            ...statsRes.rows[0],
            ...totalStockRes.rows[0]
        });
    }
    catch (error) {
        console.error('Error obteniendo estadísticas de materiales:', error);
        res.status(500).json({ error: 'Error al obtener estadísticas de catálogo.' });
    }
});
// =========================================================================
// 3. CONSULTAR DETALLE DE UN PRODUCTO POR SKU (CON EXISTENCIAS POR LOTE Y BIN)
// =========================================================================
router.get('/:sku', auth_js_1.authMiddleware, async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const cleanSku = String(req.params.sku).trim().toUpperCase();
        const prodRes = await index_js_1.db.query(`SELECT * FROM master_products WHERE tenant_id = $1 AND UPPER(sku) = $2 LIMIT 1`, [tenantId, cleanSku]);
        if (prodRes.rows.length === 0) {
            return res.status(404).json({ error: `Producto "${cleanSku}" no encontrado en el maestro de materiales.` });
        }
        const product = prodRes.rows[0];
        // Obtener quants detallados por bin y lote
        const stocksRes = await index_js_1.db.query(`SELECT s.*, b.location_code, b.storage_type, b.storage_section, b.picking_sort_order
       FROM storage_bin_stocks s
       JOIN storage_bins b ON s.storage_bin_id = b.id
       WHERE s.tenant_id = $1 AND UPPER(s.sku) = $2
       ORDER BY 
         CASE WHEN s.expiry_date IS NOT NULL THEN s.expiry_date ELSE '9999-12-31'::date END ASC,
         b.picking_sort_order ASC,
         s.total_qty DESC`, [tenantId, cleanSku]);
        res.json({
            product,
            stocks: stocksRes.rows
        });
    }
    catch (error) {
        console.error('Error obteniendo detalle de producto:', error);
        res.status(500).json({ error: 'Error al consultar producto.' });
    }
});
// =========================================================================
// 4. CREAR NUEVO PRODUCTO EN EL MAESTRO (MM01)
// =========================================================================
router.post('/', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const { sku, description, category, unitOfMeasure, batchManagementRequired, hasExpirationDate, minShelfLifeDays, totalShelfLifeDays, preferredStorageType, preferredBinCode, unitsPerBox, boxesPerPallet, weightKg, pickingStrategy, allowMixedBatchesInPicking } = req.body;
        if (!sku || !description) {
            return res.status(400).json({ error: 'El código de SKU y la Descripción son obligatorios.' });
        }
        const cleanSku = String(sku).trim().toUpperCase();
        const isPerishable = Boolean(hasExpirationDate);
        const isBatch = Boolean(batchManagementRequired) || isPerishable;
        // Regla de Oro: Si tiene vencimiento, la estrategia por defecto DEBE ser FEFO
        let finalPickingStrategy = pickingStrategy;
        if (!finalPickingStrategy) {
            finalPickingStrategy = isPerishable ? 'FEFO' : 'FIFO';
        }
        const insertRes = await index_js_1.db.query(`INSERT INTO master_products (
         tenant_id, sku, description, category, unit_of_measure,
         batch_management_required, has_expiration_date, min_shelf_life_days, total_shelf_life_days,
         preferred_storage_type, preferred_bin_code, units_per_box, boxes_per_pallet, weight_kg,
         picking_strategy, allow_mixed_batches_in_picking
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING *`, [
            tenantId,
            cleanSku,
            String(description).trim(),
            category || 'GENERAL',
            unitOfMeasure || 'UN',
            isBatch,
            isPerishable,
            Number(minShelfLifeDays) || 0,
            Number(totalShelfLifeDays) || 0,
            preferredStorageType || 'RACK_PICKING',
            preferredBinCode || null,
            Number(unitsPerBox) || 1,
            Number(boxesPerPallet) || 1,
            Number(weightKg) || 0,
            finalPickingStrategy,
            Boolean(allowMixedBatchesInPicking)
        ]);
        // Auditoría
        await index_js_1.db.query(`INSERT INTO audit_logs (tenant_id, user_id, action, details)
       VALUES ($1, $2, 'CREATE_MASTER_PRODUCT', $3)`, [
            tenantId,
            req.user.id,
            JSON.stringify({ sku: cleanSku, pickingStrategy: finalPickingStrategy, hasExpirationDate: isPerishable })
        ]);
        res.status(201).json({
            message: `Producto "${cleanSku}" registrado con éxito en el catálogo.`,
            product: insertRes.rows[0]
        });
    }
    catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: `El producto con SKU "${req.body.sku}" ya existe en el maestro.` });
        }
        console.error('Error creando producto:', error);
        res.status(500).json({ error: 'Error al registrar producto.' });
    }
});
// =========================================================================
// 5. MODIFICAR PRODUCTO EXISTENTE (MM02)
// =========================================================================
router.put('/:id', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const productId = req.params.id;
        const { description, category, unitOfMeasure, batchManagementRequired, hasExpirationDate, minShelfLifeDays, totalShelfLifeDays, preferredStorageType, preferredBinCode, unitsPerBox, boxesPerPallet, weightKg, pickingStrategy, allowMixedBatchesInPicking, isActive } = req.body;
        const isPerishable = Boolean(hasExpirationDate);
        const isBatch = Boolean(batchManagementRequired) || isPerishable;
        const finalStrategy = pickingStrategy || (isPerishable ? 'FEFO' : 'FIFO');
        const updateRes = await index_js_1.db.query(`UPDATE master_products
       SET description = COALESCE($1, description),
           category = COALESCE($2, category),
           unit_of_measure = COALESCE($3, unit_of_measure),
           batch_management_required = $4,
           has_expiration_date = $5,
           min_shelf_life_days = COALESCE($6, min_shelf_life_days),
           total_shelf_life_days = COALESCE($7, total_shelf_life_days),
           preferred_storage_type = COALESCE($8, preferred_storage_type),
           preferred_bin_code = $9,
           units_per_box = COALESCE($10, units_per_box),
           boxes_per_pallet = COALESCE($11, boxes_per_pallet),
           weight_kg = COALESCE($12, weight_kg),
           picking_strategy = $13,
           allow_mixed_batches_in_picking = $14,
           is_active = COALESCE($15, is_active),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $16 AND tenant_id = $17
       RETURNING *`, [
            description ? String(description).trim() : null,
            category,
            unitOfMeasure,
            isBatch,
            isPerishable,
            minShelfLifeDays !== undefined ? Number(minShelfLifeDays) : null,
            totalShelfLifeDays !== undefined ? Number(totalShelfLifeDays) : null,
            preferredStorageType,
            preferredBinCode || null,
            unitsPerBox !== undefined ? Number(unitsPerBox) : null,
            boxesPerPallet !== undefined ? Number(boxesPerPallet) : null,
            weightKg !== undefined ? Number(weightKg) : null,
            finalStrategy,
            Boolean(allowMixedBatchesInPicking),
            isActive !== undefined ? Boolean(isActive) : null,
            productId,
            tenantId
        ]);
        if (updateRes.rows.length === 0) {
            return res.status(404).json({ error: 'Producto no encontrado.' });
        }
        res.json({
            message: 'Ficha de producto actualizada con éxito.',
            product: updateRes.rows[0]
        });
    }
    catch (error) {
        console.error('Error actualizando producto:', error);
        res.status(500).json({ error: 'Error al actualizar producto.' });
    }
});
// =========================================================================
// 6. ELIMINAR / DAR DE BAJA PRODUCTO
// =========================================================================
router.delete('/:id', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const productId = req.params.id;
        // Verificar si el SKU tiene stock activo en los almacenes
        const checkStock = await index_js_1.db.query(`SELECT p.sku, COALESCE(SUM(s.total_qty), 0) as total_stock
       FROM master_products p
       LEFT JOIN storage_bin_stocks s ON p.sku = s.sku AND p.tenant_id = s.tenant_id
       WHERE p.id = $1 AND p.tenant_id = $2
       GROUP BY p.sku`, [productId, tenantId]);
        if (checkStock.rows.length === 0) {
            return res.status(404).json({ error: 'Producto no encontrado.' });
        }
        const { sku, total_stock } = checkStock.rows[0];
        if (Number(total_stock) > 0) {
            return res.status(400).json({
                error: `No es posible eliminar el producto "${sku}" porque cuenta con ${total_stock} unidades en existencia en los bines del almacén. Debe realizar un vaciado o ajuste de stock previo.`
            });
        }
        await index_js_1.db.query('DELETE FROM master_products WHERE id = $1 AND tenant_id = $2', [productId, tenantId]);
        res.json({ message: `Producto "${sku}" eliminado del catálogo maestro.` });
    }
    catch (error) {
        console.error('Error eliminando producto:', error);
        res.status(500).json({ error: 'Error al eliminar producto.' });
    }
});
// =========================================================================
// 7. CARGA MASIVA DE PRODUCTOS (EXCEL / CSV / ARRAY)
// =========================================================================
router.post('/bulk', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    try {
        const tenantId = req.user.tenantId;
        const { products } = req.body;
        if (!Array.isArray(products) || products.length === 0) {
            return res.status(400).json({ error: 'Debe enviar un arreglo de productos a importar.' });
        }
        let inserted = 0;
        let updated = 0;
        let errors = [];
        for (const item of products) {
            const sku = String(item.sku || item.SKU || item.Codigo || '').trim().toUpperCase();
            const description = String(item.description || item.Descripcion || item.Nombre || '').trim();
            if (!sku || !description) {
                continue;
            }
            const category = item.category || item.Categoria || 'GENERAL';
            const uom = item.unitOfMeasure || item.UOM || item.Unidad || 'UN';
            const hasExp = Boolean(item.hasExpirationDate ?? item.TieneVencimiento ?? (item.Estrategia === 'FEFO'));
            const batchReq = Boolean(item.batchManagementRequired ?? item.LoteObligatorio ?? hasExp);
            const minShelf = Number(item.minShelfLifeDays || item.VidaUtilMinima || 0);
            const totalShelf = Number(item.totalShelfLifeDays || item.VidaUtilTotal || 0);
            const storageType = item.preferredStorageType || item.TipoAlmacen || (category === 'REFRIGERADO' ? 'TEMP_CONTROLLED' : 'RACK_PICKING');
            const strat = item.pickingStrategy || item.Estrategia || (hasExp ? 'FEFO' : 'FIFO');
            const unitsBox = Number(item.unitsPerBox || item.UnidadesPorCaja || 1);
            const boxesPal = Number(item.boxesPerPallet || item.CajasPorPallet || 1);
            const weight = Number(item.weightKg || item.PesoKg || 0);
            try {
                const resUpsert = await index_js_1.db.query(`INSERT INTO master_products (
             tenant_id, sku, description, category, unit_of_measure,
             batch_management_required, has_expiration_date, min_shelf_life_days, total_shelf_life_days,
             preferred_storage_type, picking_strategy, units_per_box, boxes_per_pallet, weight_kg
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT (tenant_id, sku)
           DO UPDATE SET
             description = EXCLUDED.description,
             category = EXCLUDED.category,
             unit_of_measure = EXCLUDED.unit_of_measure,
             batch_management_required = EXCLUDED.batch_management_required,
             has_expiration_date = EXCLUDED.has_expiration_date,
             min_shelf_life_days = EXCLUDED.min_shelf_life_days,
             total_shelf_life_days = EXCLUDED.total_shelf_life_days,
             preferred_storage_type = EXCLUDED.preferred_storage_type,
             picking_strategy = EXCLUDED.picking_strategy,
             units_per_box = EXCLUDED.units_per_box,
             boxes_per_pallet = EXCLUDED.boxes_per_pallet,
             weight_kg = EXCLUDED.weight_kg,
             updated_at = CURRENT_TIMESTAMP
           RETURNING (xmax = 0) AS is_insert`, [
                    tenantId, sku, description, category, uom,
                    batchReq, hasExp, minShelf, totalShelf,
                    storageType, strat, unitsBox, boxesPal, weight
                ]);
                if (resUpsert.rows[0]?.is_insert) {
                    inserted++;
                }
                else {
                    updated++;
                }
            }
            catch (err) {
                errors.push(`Error en SKU ${sku}: ${err.message}`);
            }
        }
        res.json({
            message: `Procesamiento masivo completado. ${inserted} creados, ${updated} actualizados.`,
            inserted,
            updated,
            errors
        });
    }
    catch (error) {
        console.error('Error en carga masiva de productos:', error);
        res.status(500).json({ error: 'Error al procesar lote masivo de productos.' });
    }
});
exports.default = router;
