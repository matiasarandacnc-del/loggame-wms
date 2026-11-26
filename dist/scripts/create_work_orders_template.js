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
Object.defineProperty(exports, "__esModule", { value: true });
const XLSX = __importStar(require("xlsx"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
// ============================================================================
// 1. DATOS DE EJEMPLO DE ÓRDENES DE TRABAJO (Hoja 1)
// ============================================================================
const orderData = [
    // Encabezados exactos soportados por el backend y la vista modal
    [
        'numero_orden',
        'tipo_tarea',
        'ubicacion_origen',
        'ubicacion_destino',
        'sku',
        'descripcion',
        'cantidad',
        'pallet_id'
    ],
    // 1. ORDEN DE PICKING MULTILÍNEA (Las dos filas comparten numero_orden ORD-PICK-1001)
    [
        'ORD-PICK-1001',
        'PICKING',
        '01-01-01',
        'MESA-PACKING-01',
        'ALIM-LACT-01',
        'Leche Entera Larga Vida 1L',
        12,
        ''
    ],
    [
        'ORD-PICK-1001',
        'PICKING',
        '01-01-02',
        'MESA-PACKING-01',
        'FARMA-MED-01',
        'Paracetamol 500mg x 20 comp',
        6,
        ''
    ],
    // 2. ORDEN DE PICKING SIMPLE
    [
        'ORD-PICK-1002',
        'PICKING',
        '02-01-01',
        'DESPACHO-01',
        'PROD-A01',
        'Aceite de Girasol 1.5L',
        8,
        ''
    ],
    // 3. ORDEN DE TRASLADO / REPOSICIÓN (Autoelevador / Forklift de Rack Alto a Rack Bajo)
    [
        'ORD-TRF-2001',
        'TRANSFER',
        'PAS-04-RACK-12-N4',
        '01-01-01',
        'ALIM-LACT-01',
        'Reposición Pallet a Nivel Suelo',
        48,
        'PAL-8810'
    ],
    // 4. ORDEN DE TRASLADO ENTRE NAVES / INTERNO
    [
        'ORD-TRF-2002',
        'TRANSFER',
        'PAS-08-RACK-05-N3',
        'PAS-02-RACK-01-N2',
        'PROD-B02',
        'Reubicación de Pallet en Tránsito',
        24,
        'PAL-9022'
    ],
    // 5. ORDEN DE INVENTARIO CÍCLICO / AUDITORÍA DE STOCK
    [
        'ORD-INV-3001',
        'INVENTORY',
        '01-01-02',
        '',
        'FARMA-MED-01',
        'Conteo Cíclico Ubicación Farmacia',
        50,
        ''
    ],
    // 6. ORDEN DE INVENTARIO CÍCLICO 2
    [
        'ORD-INV-3002',
        'INVENTORY',
        '02-02-01',
        '',
        'IND-REP-900',
        'Auditoría Física de Stock vs Sistema',
        15,
        ''
    ],
    // 7. ORDEN DE DESPACHO / CONTROL DE MUELLE
    [
        'ORD-DSP-4001',
        'DISPATCH',
        'MUELLE-01',
        'CAMION-RAMPA-02',
        'PROD-A01',
        'Carga en Camión Despacho Norte',
        8,
        'PAL-EXP-101'
    ]
];
// ============================================================================
// 2. GUÍA DE TIPOS DE TAREA (Hoja 2)
// ============================================================================
const taskGuideData = [
    [
        'Tipo de Tarea',
        'Perfil / Rol Responsable',
        'Propósito Operativo',
        'Campos Obligatorios',
        'Comportamiento en LogGame'
    ],
    [
        'PICKING',
        'PICKER (Preparador)',
        'Recolección de productos desde las ubicaciones del almacén para conformar pedidos de clientes o producción.',
        'numero_orden, tipo_tarea, ubicacion_origen, sku, cantidad',
        'Si varias filas tienen el mismo numero_orden, se agrupan en una única orden multilínea optimizada por recorrido. El picker escanea origen, producto y confirma cantidad. Respeta la estrategia FEFO/FIFO del maestro de productos.'
    ],
    [
        'TRANSFER',
        'FORKLIFT (Clarkista / Autoelevador)',
        'Traslado de mercadería o pallets completos entre dos ubicaciones (ej. bajada de reserva alta a picking, o movimiento entre naves).',
        'numero_orden, tipo_tarea, ubicacion_origen, ubicacion_destino, sku, cantidad (pallet_id muy recomendado)',
        'Aparece en la pantalla de autoelevadores. Requiere confirmar origen, pallet y destino para garantizar que el stock quede ubicado correctamente en la nueva posición sin mermas.'
    ],
    [
        'INVENTORY',
        'INVENTORY_LEAD (Auditor de Inventario)',
        'Conteo físico de stock por ubicación para auditar diferencias, quiebres de mercadería o controles cíclicos.',
        'numero_orden, tipo_tarea, ubicacion_origen, sku, cantidad (stock esperado)',
        'Aparece en el terminal de inventario. El auditor escanea la ubicación física y carga las unidades reales. Si hay discrepancia, el sistema registra el evento y ajusta el inventario.'
    ],
    [
        'DISPATCH',
        'DISPATCH (Controlador de Despacho)',
        'Verificación y control de carga en muelle antes de la salida del transporte.',
        'numero_orden, tipo_tarea, ubicacion_origen (muelle), ubicacion_destino (camión/rampa), sku, cantidad',
        'Controla que los bultos/pallets preparados correspondan a la orden de despacho antes de liberar el transporte.'
    ]
];
// ============================================================================
// 3. DICCIONARIO DE COLUMNAS (Hoja 3)
// ============================================================================
const dictData = [
    [
        'Columna',
        'Tipo de Dato',
        'Obligatorio',
        'Ejemplo',
        'Descripción Técnica y Operativa'
    ],
    [
        'numero_orden',
        'Texto / Alfanumérico',
        'SÍ',
        'ORD-PICK-1001',
        'Identificador único del pedido u orden de trabajo. Filas consecutivas con el mismo valor se agrupan en una sola orden multilínea.'
    ],
    [
        'tipo_tarea',
        'Texto (Mayúsculas)',
        'SÍ',
        'PICKING, TRANSFER, INVENTORY, DISPATCH',
        'Determina el flujo operativo y qué perfil de colaborador visualizará y ejecutará la tarea en su terminal.'
    ],
    [
        'ubicacion_origen',
        'Texto',
        'SÍ',
        '01-01-01 / PAS-04-RACK-12-N4',
        'Coordenada física de donde se debe tomar el producto o pallet. Debe coincidir con las ubicaciones registradas en el layout.'
    ],
    [
        'ubicacion_destino',
        'Texto',
        'Condicional (Obligatorio en TRANSFER)',
        '01-01-01 / MESA-PACKING-01 / MUELLE-02',
        'Ubicación hacia donde se mueve el material. Para PICKING es opcional (mesa de empaque). Para TRANSFER es mandatorio.'
    ],
    [
        'sku',
        'Texto / Alfanumérico',
        'SÍ',
        'ALIM-LACT-01',
        'Código del material o producto. Debe coincidir con el catálogo del Maestro de Materiales.'
    ],
    [
        'descripcion',
        'Texto',
        'Opcional',
        'Leche Entera Larga Vida 1L',
        'Nombre o descripción que verá el operario en su terminal o pistola lectora para validar visualmente el producto.'
    ],
    [
        'cantidad',
        'Numérico (Entero o Decimal)',
        'SÍ',
        '12',
        'Cantidad de unidades requeridas para la tarea (unidades a recolectar, trasladar o contar).'
    ],
    [
        'pallet_id',
        'Texto / Alfanumérico',
        'Opcional',
        'PAL-8810',
        'Código de matrícula / LPN del pallet. Muy útil en transferencias de autoelevadores y pallets completos.'
    ]
];
// ============================================================================
// CONSTRUCCIÓN DEL WORKBOOK CON SHEETJS
// ============================================================================
const wb = XLSX.utils.book_new();
const wsOrders = XLSX.utils.aoa_to_sheet(orderData);
wsOrders['!cols'] = [
    { wch: 18 }, // numero_orden
    { wch: 14 }, // tipo_tarea
    { wch: 22 }, // ubicacion_origen
    { wch: 22 }, // ubicacion_destino
    { wch: 18 }, // sku
    { wch: 38 }, // descripcion
    { wch: 12 }, // cantidad
    { wch: 16 } // pallet_id
];
XLSX.utils.book_append_sheet(wb, wsOrders, 'Ordenes_de_Trabajo');
const wsGuide = XLSX.utils.aoa_to_sheet(taskGuideData);
wsGuide['!cols'] = [
    { wch: 16 }, // Tipo de Tarea
    { wch: 25 }, // Perfil / Rol
    { wch: 45 }, // Propósito
    { wch: 45 }, // Campos obligatorios
    { wch: 60 } // Comportamiento
];
XLSX.utils.book_append_sheet(wb, wsGuide, 'Guia_Tipos_de_Tarea');
const wsDict = XLSX.utils.aoa_to_sheet(dictData);
wsDict['!cols'] = [
    { wch: 20 }, // Columna
    { wch: 18 }, // Tipo de dato
    { wch: 16 }, // Obligatorio
    { wch: 24 }, // Ejemplo
    { wch: 60 } // Descripción
];
XLSX.utils.book_append_sheet(wb, wsDict, 'Diccionario_Columnas');
// ============================================================================
// GUARDAR ARCHIVOS EN PUBLIC Y EN RAÍZ
// ============================================================================
const publicPathXlsx = path.resolve('d:/Downloads/foca/wms-saas/src/public/Plantilla_Carga_Masiva_Ordenes_LogGame.xlsx');
const rootPathXlsx = path.resolve('d:/Downloads/foca/Plantilla_Carga_Masiva_Ordenes_LogGame.xlsx');
XLSX.writeFile(wb, publicPathXlsx);
XLSX.writeFile(wb, rootPathXlsx);
// Generar también versión CSV UTF-8 con BOM
const csvLines = orderData.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','));
const csvContent = '\uFEFF' + csvLines.join('\r\n');
const publicPathCsv = path.resolve('d:/Downloads/foca/wms-saas/src/public/Plantilla_Carga_Masiva_Ordenes_LogGame.csv');
const rootPathCsv = path.resolve('d:/Downloads/foca/Plantilla_Carga_Masiva_Ordenes_LogGame.csv');
fs.writeFileSync(publicPathCsv, csvContent, 'utf8');
fs.writeFileSync(rootPathCsv, csvContent, 'utf8');
console.log('✅ Archivos generados con éxito:');
console.log(' - ' + publicPathXlsx);
console.log(' - ' + rootPathXlsx);
console.log(' - ' + publicPathCsv);
console.log(' - ' + rootPathCsv);
