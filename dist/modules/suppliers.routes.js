"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const router = (0, express_1.Router)();
// =========================================================================
// 0. PORTAL B2B DE AUTOGESTIÓN DE PROVEEDORES (LINK INDEPENDIENTE)
// =========================================================================
// 0.1 Login de Proveedor (Por CUIT o Usuario)
router.post('/portal/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        res.status(400).json({ error: 'Ingresa CUIT / Usuario y contraseña.' });
        return;
    }
    try {
        const cleanUser = String(username).trim();
        const supRes = await index_js_1.db.query(`SELECT s.*, t.business_name as warehouse_name
       FROM suppliers s
       JOIN tenants t ON t.id = s.tenant_id
       WHERE (LOWER(s.portal_user) = LOWER($1) OR s.tax_id = $1) AND s.is_active = true
       LIMIT 1`, [cleanUser]);
        if (supRes.rows.length === 0) {
            res.status(401).json({ error: 'Credenciales inválidas. Verifique su CUIT / Usuario.' });
            return;
        }
        const supplier = supRes.rows[0];
        // Verificar contraseña (si no tiene configurada, por defecto es 123456)
        let isMatch = false;
        if (supplier.portal_password_hash) {
            isMatch = await bcryptjs_1.default.compare(String(password), supplier.portal_password_hash);
        }
        else if (String(password) === '123456') {
            isMatch = true;
        }
        if (!isMatch) {
            res.status(401).json({ error: 'Contraseña incorrecta.' });
            return;
        }
        const payload = {
            id: supplier.id,
            supplierId: supplier.id,
            tenantId: supplier.tenant_id,
            role: 'SUPPLIER',
            username: supplier.portal_user || supplier.tax_id,
            fullName: supplier.name,
            taxId: supplier.tax_id
        };
        const token = jsonwebtoken_1.default.sign(payload, auth_js_1.JWT_SECRET, { expiresIn: '7d' });
        res.cookie('token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            maxAge: 7 * 24 * 60 * 60 * 1000
        });
        res.json({
            token,
            supplier: {
                id: supplier.id,
                name: supplier.name,
                taxId: supplier.tax_id,
                email: supplier.email,
                phone: supplier.phone,
                address: supplier.address,
                remitoType: supplier.remito_type,
                warehouseName: supplier.warehouse_name
            }
        });
    }
    catch (error) {
        console.error('Error login proveedor:', error);
        res.status(500).json({ error: 'Error interno en portal de proveedores.' });
    }
});
// 0.2 Datos y Estadísticas del Proveedor Autenticado
router.get('/portal/me', auth_js_1.authMiddleware, async (req, res) => {
    if (req.user?.role !== 'SUPPLIER' && !req.user?.supplierId) {
        res.status(403).json({ error: 'Acceso exclusivo para proveedores.' });
        return;
    }
    const supplierId = req.user.supplierId || req.user.id;
    try {
        const supRes = await index_js_1.db.query(`SELECT s.*, t.business_name as warehouse_name
       FROM suppliers s
       JOIN tenants t ON t.id = s.tenant_id
       WHERE s.id = $1`, [supplierId]);
        if (supRes.rows.length === 0) {
            res.status(404).json({ error: 'Proveedor no encontrado.' });
            return;
        }
        const supplier = supRes.rows[0];
        // Estadísticas
        const statsRes = await index_js_1.db.query(`SELECT 
         COUNT(*) as total_appointments,
         COUNT(*) FILTER (WHERE status = 'PENDING') as pending_count,
         COUNT(*) FILTER (WHERE status = 'APPROVED') as approved_count,
         COUNT(*) FILTER (WHERE status = 'ARRIVED') as arrived_count,
         (SELECT COUNT(*) FROM supplier_parts_mapping WHERE supplier_id = $1) as parts_count
       FROM delivery_appointments
       WHERE supplier_id = $1`, [supplierId]);
        res.json({
            supplier: {
                id: supplier.id,
                name: supplier.name,
                taxId: supplier.tax_id,
                email: supplier.email,
                phone: supplier.phone,
                address: supplier.address,
                remitoType: supplier.remito_type,
                warehouseName: supplier.warehouse_name
            },
            stats: statsRes.rows[0]
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Error al consultar perfil del proveedor.' });
    }
});
// 0.3 Catálogo de Part Numbers del Proveedor para Selección Rápida en ASN
router.get('/portal/parts', auth_js_1.authMiddleware, async (req, res) => {
    if (req.user?.role !== 'SUPPLIER' && !req.user?.supplierId) {
        res.status(403).json({ error: 'Acceso exclusivo para proveedores.' });
        return;
    }
    const supplierId = req.user.supplierId || req.user.id;
    try {
        const partsRes = await index_js_1.db.query(`SELECT part_number, internal_sku, description, default_location
       FROM supplier_parts_mapping
       WHERE supplier_id = $1
       ORDER BY part_number ASC`, [supplierId]);
        res.json(partsRes.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener piezas del proveedor.' });
    }
});
// 0.4 Listar Turnos Solicitados por este Proveedor
router.get('/portal/appointments', auth_js_1.authMiddleware, async (req, res) => {
    if (req.user?.role !== 'SUPPLIER' && !req.user?.supplierId) {
        res.status(403).json({ error: 'Acceso exclusivo para proveedores.' });
        return;
    }
    const supplierId = req.user.supplierId || req.user.id;
    try {
        const appointmentsRes = await index_js_1.db.query(`SELECT da.*,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', dal.id,
                  'po_line_number', dal.po_line_number,
                  'supplier_part_number', dal.supplier_part_number,
                  'internal_sku', dal.internal_sku,
                  'description', dal.description,
                  'expected_qty', dal.expected_qty
                ) ORDER BY dal.po_line_number ASC)
                FROM delivery_appointment_lines dal
                WHERE dal.appointment_id = da.id
              ), '[]'::json) as lines
       FROM delivery_appointments da
       WHERE da.supplier_id = $1
       ORDER BY da.scheduled_date DESC, da.scheduled_time_slot ASC`, [supplierId]);
        res.json(appointmentsRes.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al consultar turnos.' });
    }
});
// 0.5 Solicitar Nuevo Turno desde el Portal del Proveedor (con pre-carga OC)
router.post('/portal/appointments', auth_js_1.authMiddleware, async (req, res) => {
    if (req.user?.role !== 'SUPPLIER' && !req.user?.supplierId) {
        res.status(403).json({ error: 'Acceso exclusivo para proveedores.' });
        return;
    }
    const supplierId = req.user.supplierId || req.user.id;
    const tenantId = req.user.tenantId;
    const { purchase_order_number, scheduled_date, scheduled_time_slot, driver_name, vehicle_plate, carrier_name, notes, lines } = req.body;
    if (!scheduled_date || !scheduled_time_slot) {
        res.status(400).json({ error: 'Fecha de entrega y franja horaria requeridas.' });
        return;
    }
    try {
        const appNumber = `TRN-${Date.now().toString().slice(-6)}`;
        const appRes = await index_js_1.db.query(`INSERT INTO delivery_appointments (
         tenant_id, supplier_id, appointment_number, purchase_order_number,
         scheduled_date, scheduled_time_slot, dock_number, status,
         driver_name, vehicle_plate, carrier_name, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'POR ASIGNAR', 'PENDING', $7, $8, $9, $10)
       RETURNING *`, [
            tenantId,
            supplierId,
            appNumber,
            purchase_order_number ? purchase_order_number.trim() : null,
            scheduled_date,
            scheduled_time_slot,
            driver_name || null,
            vehicle_plate || null,
            carrier_name || null,
            notes || null
        ]);
        const appointment = appRes.rows[0];
        // Pre-cargar renglones
        if (Array.isArray(lines) && lines.length > 0) {
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                await index_js_1.db.query(`INSERT INTO delivery_appointment_lines (
             appointment_id, purchase_order_number, po_line_number,
             supplier_part_number, internal_sku, description,
             expected_qty, suggested_location
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
                    appointment.id,
                    purchase_order_number || null,
                    i + 1,
                    line.supplier_part_number || line.part_number || null,
                    line.internal_sku || line.sku || 'PROD-GEN',
                    line.description || 'Mercadería informada por proveedor',
                    Number(line.expected_qty || line.qty || 1),
                    line.suggested_location || '01-01-01'
                ]);
            }
        }
        res.status(201).json({
            success: true,
            message: `¡Turno ${appointment.appointment_number} solicitado exitosamente! Quedó pendiente de validación por el almacén.`,
            appointment
        });
    }
    catch (error) {
        console.error('Error solicitando turno desde portal:', error);
        res.status(500).json({ error: 'Error al registrar solicitud de turno.' });
    }
});
// =========================================================================
// 1. MAESTRO DE PROVEEDORES & CONFIGURACIÓN OCR
// =========================================================================
// 1.1 Listar Proveedores
router.get('/', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const suppliersRes = await index_js_1.db.query(`SELECT s.*,
              (SELECT COUNT(*) FROM supplier_parts_mapping spm WHERE spm.supplier_id = s.id) as parts_count,
              (SELECT COUNT(*) FROM delivery_appointments da WHERE da.supplier_id = s.id) as appointments_count
       FROM suppliers s
       WHERE s.tenant_id = $1
       ORDER BY s.name ASC`, [tenantId]);
        res.json(suppliersRes.rows);
    }
    catch (error) {
        console.error('Error al obtener proveedores:', error);
        res.status(500).json({ error: 'Error al consultar proveedores.' });
    }
});
// 1.2 Obtener Detalle de un Proveedor
router.get('/:id', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    try {
        const supplierRes = await index_js_1.db.query(`SELECT * FROM suppliers WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
        if (supplierRes.rows.length === 0) {
            res.status(404).json({ error: 'Proveedor no encontrado.' });
            return;
        }
        res.json(supplierRes.rows[0]);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al consultar proveedor.' });
    }
});
// 1.3 Crear Proveedor
router.post('/', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { name, tax_id, email, phone, address, remito_type, ocr_config } = req.body;
    if (!name || !tax_id) {
        res.status(400).json({ error: 'El Nombre/Razón Social y el CUIT son obligatorios.' });
        return;
    }
    try {
        const cleanTaxId = tax_id.trim();
        const existing = await index_js_1.db.query(`SELECT id FROM suppliers WHERE tenant_id = $1 AND tax_id = $2`, [tenantId, cleanTaxId]);
        if (existing.rows.length > 0) {
            res.status(409).json({ error: `Ya existe un proveedor registrado con el CUIT ${cleanTaxId}.` });
            return;
        }
        const defaultOcr = ocr_config || {
            table_start_keyword: 'DETALLE',
            table_end_keyword: 'TOTAL',
            sku_column_index: 0,
            description_column_index: 1,
            qty_column_index: 2,
            notes: 'Plantilla estándar de remito'
        };
        const insertRes = await index_js_1.db.query(`INSERT INTO suppliers (tenant_id, name, tax_id, email, phone, address, remito_type, ocr_config)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`, [
            tenantId,
            name.trim(),
            cleanTaxId,
            email || null,
            phone || null,
            address || null,
            remito_type || 'STANDARD',
            JSON.stringify(defaultOcr)
        ]);
        res.status(201).json(insertRes.rows[0]);
    }
    catch (error) {
        console.error('Error al registrar proveedor:', error);
        res.status(500).json({ error: 'Error al registrar proveedor.' });
    }
});
// 1.4 Actualizar Proveedor & Plantilla OCR
router.put('/:id', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { name, tax_id, email, phone, address, remito_type, ocr_config, is_active } = req.body;
    try {
        const updateRes = await index_js_1.db.query(`UPDATE suppliers
       SET name = COALESCE($1, name),
           tax_id = COALESCE($2, tax_id),
           email = COALESCE($3, email),
           phone = COALESCE($4, phone),
           address = COALESCE($5, address),
           remito_type = COALESCE($6, remito_type),
           ocr_config = COALESCE($7::jsonb, ocr_config),
           is_active = COALESCE($8, is_active)
       WHERE id = $9 AND tenant_id = $10
       RETURNING *`, [
            name ? name.trim() : null,
            tax_id ? tax_id.trim() : null,
            email,
            phone,
            address,
            remito_type,
            ocr_config ? JSON.stringify(ocr_config) : null,
            typeof is_active === 'boolean' ? is_active : null,
            id,
            tenantId
        ]);
        if (updateRes.rows.length === 0) {
            res.status(404).json({ error: 'Proveedor no encontrado.' });
            return;
        }
        res.json(updateRes.rows[0]);
    }
    catch (error) {
        console.error('Error al actualizar proveedor:', error);
        res.status(500).json({ error: 'Error al actualizar datos del proveedor.' });
    }
});
// =========================================================================
// 2. CATÁLOGO DE PART NUMBERS (PROVEEDOR) VS SKU NUESTRO (WMS INTERNO)
// =========================================================================
// 2.1 Listar Mapeos de un Proveedor
router.get('/:id/parts', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    try {
        const partsRes = await index_js_1.db.query(`SELECT * FROM supplier_parts_mapping
       WHERE supplier_id = $1 AND tenant_id = $2
       ORDER BY part_number ASC`, [id, tenantId]);
        res.json(partsRes.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener equivalencias de códigos.' });
    }
});
// 2.2 Crear o Actualizar Mapeo de Part Number
router.post('/:id/parts', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    const { part_number, internal_sku, description, default_location } = req.body;
    if (!part_number || !internal_sku) {
        res.status(400).json({ error: 'El Part Number del proveedor y el SKU Interno son obligatorios.' });
        return;
    }
    try {
        const cleanPart = part_number.trim().toUpperCase();
        const cleanSku = internal_sku.trim().toUpperCase();
        const upsertRes = await index_js_1.db.query(`INSERT INTO supplier_parts_mapping (tenant_id, supplier_id, part_number, internal_sku, description, default_location)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, supplier_id, part_number)
       DO UPDATE SET internal_sku = EXCLUDED.internal_sku,
                     description = EXCLUDED.description,
                     default_location = EXCLUDED.default_location
       RETURNING *`, [
            tenantId,
            id,
            cleanPart,
            cleanSku,
            description ? description.trim() : `Pieza ${cleanPart} (${cleanSku})`,
            default_location ? default_location.trim() : '01-01-01'
        ]);
        res.status(201).json(upsertRes.rows[0]);
    }
    catch (error) {
        console.error('Error al guardar equivalencia:', error);
        res.status(500).json({ error: 'Error al guardar equivalencia de código.' });
    }
});
// 2.3 Eliminar Mapeo de Part Number
router.delete('/:id/parts/:partId', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id, partId } = req.params;
    try {
        await index_js_1.db.query(`DELETE FROM supplier_parts_mapping WHERE id = $1 AND supplier_id = $2 AND tenant_id = $3`, [partId, id, tenantId]);
        res.json({ success: true });
    }
    catch (error) {
        res.status(500).json({ error: 'Error al eliminar equivalencia.' });
    }
});
// 2.4 Búsqueda y Traducción Rápida de Part Number a SKU Interno (Lookup)
router.post('/lookup-part', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { supplier_id, part_number } = req.body;
    if (!part_number) {
        res.status(400).json({ error: 'Part number no proporcionado.' });
        return;
    }
    try {
        const cleanPart = part_number.trim().toUpperCase();
        let query = `
      SELECT spm.*, s.name as supplier_name, s.tax_id as supplier_cuit
      FROM supplier_parts_mapping spm
      JOIN suppliers s ON s.id = spm.supplier_id
      WHERE spm.tenant_id = $1 AND UPPER(spm.part_number) = $2
    `;
        const params = [tenantId, cleanPart];
        if (supplier_id) {
            query += ` AND spm.supplier_id = $3`;
            params.push(supplier_id);
        }
        query += ` LIMIT 1`;
        const matchRes = await index_js_1.db.query(query, params);
        if (matchRes.rows.length > 0) {
            res.json({
                found: true,
                match: matchRes.rows[0]
            });
        }
        else {
            res.json({
                found: false,
                part_number: cleanPart
            });
        }
    }
    catch (error) {
        res.status(500).json({ error: 'Error en búsqueda de Part Number.' });
    }
});
// =========================================================================
// 3. TURNERO DE PROVEEDORES & PRE-CARGA DE OC (DÁRSENAS / MUELLES)
// =========================================================================
// 3.1 Listar Turnos de Entrega
router.get('/appointments/list', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { date, status, supplier_id } = req.query;
    try {
        let query = `
      SELECT da.*,
             COALESCE(s.name, da.supplier_name_manual, da.carrier_name, 'Proveedor Directo') as supplier_name,
             s.tax_id as supplier_cuit,
             COALESCE(s.phone, da.driver_phone) as supplier_phone,
             u.full_name as approved_by_name,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'id', dal.id,
                 'purchase_order_number', dal.purchase_order_number,
                 'po_line_number', dal.po_line_number,
                 'supplier_part_number', dal.supplier_part_number,
                 'internal_sku', dal.internal_sku,
                 'description', dal.description,
                 'expected_qty', dal.expected_qty,
                 'suggested_location', dal.suggested_location
               ) ORDER BY dal.po_line_number ASC)
               FROM delivery_appointment_lines dal
               WHERE dal.appointment_id = da.id
             ), '[]'::json) as lines
      FROM delivery_appointments da
      LEFT JOIN suppliers s ON s.id = da.supplier_id
      LEFT JOIN users u ON u.id = da.approved_by_user_id
      WHERE da.tenant_id = $1
    `;
        const params = [tenantId];
        if (date) {
            params.push(date);
            query += ` AND da.scheduled_date = $${params.length}`;
        }
        if (status) {
            params.push(status);
            query += ` AND da.status = $${params.length}`;
        }
        if (supplier_id) {
            params.push(supplier_id);
            query += ` AND da.supplier_id = $${params.length}`;
        }
        query += ` ORDER BY da.scheduled_date DESC, da.scheduled_time_slot ASC`;
        const appointmentsRes = await index_js_1.db.query(query, params);
        res.json(appointmentsRes.rows);
    }
    catch (error) {
        console.error('Error al listar turnos:', error);
        res.status(500).json({ error: 'Error al listar turnos de proveedores.' });
    }
});
// 3.2 Listar Turnos Aprobados de Hoy (Para Ingesta Rápida en Muelle)
router.get('/appointments/today-approved', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const query = `
      SELECT da.*,
             s.name as supplier_name,
             s.tax_id as supplier_cuit,
             s.remito_type,
             s.ocr_config,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'id', dal.id,
                 'purchase_order_number', dal.purchase_order_number,
                 'po_line_number', dal.po_line_number,
                 'supplier_part_number', dal.supplier_part_number,
                 'internal_sku', dal.internal_sku,
                 'description', dal.description,
                 'expected_qty', dal.expected_qty,
                 'suggested_location', dal.suggested_location
               ) ORDER BY dal.po_line_number ASC)
               FROM delivery_appointment_lines dal
               WHERE dal.appointment_id = da.id
             ), '[]'::json) as lines
      FROM delivery_appointments da
      JOIN suppliers s ON s.id = da.supplier_id
      WHERE da.tenant_id = $1
        AND (da.scheduled_date = CURRENT_DATE OR da.status = 'APPROVED')
        AND da.status IN ('APPROVED', 'PENDING')
      ORDER BY da.scheduled_time_slot ASC
    `;
        const appointmentsRes = await index_js_1.db.query(query, [tenantId]);
        res.json(appointmentsRes.rows);
    }
    catch (error) {
        res.status(500).json({ error: 'Error al obtener turnos de hoy.' });
    }
});
// 3.3 Crear Turno con Pre-carga de Orden de Compra y Líneas
router.post('/appointments', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { supplier_id, purchase_order_number, scheduled_date, scheduled_time_slot, dock_number, driver_name, vehicle_plate, carrier_name, notes, lines } = req.body;
    if (!supplier_id || !scheduled_date || !scheduled_time_slot) {
        res.status(400).json({ error: 'Proveedor, fecha de entrega y franja horaria son obligatorios.' });
        return;
    }
    try {
        const appNumber = `TRN-${Date.now().toString().slice(-6)}`;
        const appRes = await index_js_1.db.query(`INSERT INTO delivery_appointments (
         tenant_id, supplier_id, appointment_number, purchase_order_number,
         scheduled_date, scheduled_time_slot, dock_number, status,
         driver_name, vehicle_plate, carrier_name, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9, $10, $11)
       RETURNING *`, [
            tenantId,
            supplier_id,
            appNumber,
            purchase_order_number ? purchase_order_number.trim() : null,
            scheduled_date,
            scheduled_time_slot,
            dock_number || 'MUELLE-IN-01',
            driver_name || null,
            vehicle_plate || null,
            carrier_name || null,
            notes || null
        ]);
        const appointment = appRes.rows[0];
        // Insertar líneas pre-cargadas si fueron enviadas
        if (Array.isArray(lines) && lines.length > 0) {
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                await index_js_1.db.query(`INSERT INTO delivery_appointment_lines (
             appointment_id, purchase_order_number, po_line_number,
             supplier_part_number, internal_sku, description,
             expected_qty, suggested_location
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
                    appointment.id,
                    line.purchase_order_number || purchase_order_number || null,
                    line.po_line_number || (i + 1),
                    line.supplier_part_number || null,
                    line.internal_sku || line.sku,
                    line.description || 'Producto pre-cargado de proveedor',
                    Number(line.expected_qty || line.qty || 1),
                    line.suggested_location || '01-01-01'
                ]);
            }
        }
        res.status(201).json(appointment);
    }
    catch (error) {
        console.error('Error al registrar turno:', error);
        res.status(500).json({ error: 'Error al registrar turno de entrega.' });
    }
});
// 3.4 Aprobar o Rechazar Turno
router.patch('/appointments/:id/status', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const userId = req.user.id;
    const { id } = req.params;
    const { status, dock_number, rejection_reason } = req.body; // 'APPROVED' | 'REJECTED' | 'CANCELLED'
    if (!['APPROVED', 'REJECTED', 'CANCELLED', 'PENDING'].includes(status)) {
        res.status(400).json({ error: 'Estado de turno inválido.' });
        return;
    }
    try {
        const updateRes = await index_js_1.db.query(`UPDATE delivery_appointments
       SET status = $1,
           dock_number = COALESCE($2, dock_number),
           rejection_reason = $3,
           approved_by_user_id = CASE WHEN $1 = 'APPROVED' THEN $4 ELSE approved_by_user_id END
       WHERE id = $5 AND tenant_id = $6
       RETURNING *`, [
            status,
            dock_number || null,
            rejection_reason || null,
            userId,
            id,
            tenantId
        ]);
        if (updateRes.rows.length === 0) {
            res.status(404).json({ error: 'Turno no encontrado.' });
            return;
        }
        res.json(updateRes.rows[0]);
    }
    catch (error) {
        console.error('Error actualizando estado de turno:', error);
        res.status(500).json({ error: 'Error al actualizar estado del turno.' });
    }
});
// 3.5 Iniciar Recepción en Muelle desde Turno (Generar Orden de Recepción WMS)
router.post('/appointments/:id/create-receiving-order', auth_js_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    const { id } = req.params;
    try {
        // 1. Obtener datos del turno
        const appRes = await index_js_1.db.query(`SELECT da.*, s.name as supplier_name, s.tax_id as supplier_cuit
       FROM delivery_appointments da
       JOIN suppliers s ON s.id = da.supplier_id
       WHERE da.id = $1 AND da.tenant_id = $2`, [id, tenantId]);
        if (appRes.rows.length === 0) {
            res.status(404).json({ error: 'Turno no encontrado.' });
            return;
        }
        const app = appRes.rows[0];
        // Si ya tiene una orden asociada, devolverla directamente
        if (app.work_order_id) {
            const existingOrder = await index_js_1.db.query(`SELECT * FROM work_orders WHERE id = $1 AND tenant_id = $2`, [app.work_order_id, tenantId]);
            if (existingOrder.rows.length > 0) {
                res.json({
                    message: 'El turno ya posee una orden de recepción activa.',
                    order: existingOrder.rows[0]
                });
                return;
            }
        }
        // 2. Obtener líneas pre-cargadas del turno
        const linesRes = await index_js_1.db.query(`SELECT * FROM delivery_appointment_lines WHERE appointment_id = $1 ORDER BY po_line_number ASC`, [app.id]);
        const orderNumber = `REC-${app.appointment_number}`;
        const dock = app.dock_number || 'MUELLE-IN-01';
        // 3. Crear orden de tipo RECEIVING
        const orderRes = await index_js_1.db.query(`INSERT INTO work_orders (
         tenant_id, order_number, task_type, priority, status,
         source_location, target_location, notes, supplier_id, appointment_id
       )
       VALUES ($1, $2, 'RECEIVING', 'HIGH', 'PENDING', $3, 'PAS-01-PICK-01', $4, $5, $6)
       RETURNING *`, [
            tenantId,
            orderNumber,
            dock,
            `Ingreso por Turno ${app.appointment_number} - Proveedor: ${app.supplier_name} (CUIT: ${app.supplier_cuit}) - Chofer: ${app.driver_name || 'N/A'} Patente: ${app.vehicle_plate || 'N/A'}`,
            app.supplier_id,
            app.id
        ]);
        const newOrder = orderRes.rows[0];
        // 4. Copiar líneas pre-cargadas a order_lines
        if (linesRes.rows.length > 0) {
            for (const l of linesRes.rows) {
                await index_js_1.db.query(`INSERT INTO order_lines (
             work_order_id, sku, description, source_location, expected_qty, supplier_part_number
           )
           VALUES ($1, $2, $3, $4, $5, $6)`, [
                    newOrder.id,
                    l.internal_sku,
                    l.description,
                    dock,
                    Number(l.expected_qty || 1),
                    l.supplier_part_number || null
                ]);
            }
        }
        // 5. Vincular orden al turno y actualizar estado a ARRIVED
        await index_js_1.db.query(`UPDATE delivery_appointments
       SET work_order_id = $1, status = 'ARRIVED'
       WHERE id = $2`, [newOrder.id, app.id]);
        res.status(201).json({
            success: true,
            order: newOrder,
            message: `Orden de ingreso ${newOrder.order_number} generada en dársena ${dock} con ${linesRes.rows.length} renglones pre-cargados.`
        });
    }
    catch (error) {
        console.error('Error al generar orden desde turno:', error);
        res.status(500).json({ error: 'Error al generar orden de recepción desde el turno.' });
    }
});
exports.default = router;
