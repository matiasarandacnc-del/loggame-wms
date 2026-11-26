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
const XLSX = __importStar(require("xlsx"));
const path_1 = __importDefault(require("path"));
const sampleRows = [
    // 1. Tarea de Picking (2 líneas para una misma orden)
    {
        numero_orden: 'PED-BATCH-001',
        tipo_tarea: 'PICKING',
        prioridad: 'HIGH',
        ubicacion_origen: 'PAS-01-RACK-03-N1',
        ubicacion_destino: '',
        sku: 'SKU-YERBA-500G',
        descripcion: 'Yerba Mate Especial 500g',
        cantidad: 10,
        pallet_id: ''
    },
    {
        numero_orden: 'PED-BATCH-001',
        tipo_tarea: 'PICKING',
        prioridad: 'HIGH',
        ubicacion_origen: 'PAS-01-RACK-07-N1',
        ubicacion_destino: '',
        sku: 'SKU-AZUCAR-1KG',
        descripcion: 'Azúcar Blanco Ledesma 1kg',
        cantidad: 5,
        pallet_id: ''
    },
    // 2. Tarea de Traslado para Autoelevador (Bajada de pallet a zona de picking)
    {
        numero_orden: 'TRF-CLARK-55',
        tipo_tarea: 'TRANSFER',
        prioridad: 'NORMAL',
        ubicacion_origen: 'PAS-08-RACK-20-N4',
        ubicacion_destino: 'PAS-01-RACK-03-N1',
        sku: 'SKU-YERBA-500G',
        descripcion: 'Pallet Completo Yerba Mate',
        cantidad: 1,
        pallet_id: 'PAL-YERBA-8821'
    },
    // 3. Tarea de Inventario / Auditoría
    {
        numero_orden: 'INV-CICLICO-P03',
        tipo_tarea: 'INVENTORY',
        prioridad: 'NORMAL',
        ubicacion_origen: 'PAS-03-RACK-10-N2',
        ubicacion_destino: '',
        sku: 'SKU-CAFE-TORRADO',
        descripcion: 'Conteo ciego de Café',
        cantidad: 24,
        pallet_id: ''
    }
];
const worksheet = XLSX.utils.json_to_sheet(sampleRows);
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, worksheet, 'Ordenes_Almacen');
const outputPath = path_1.default.resolve(process.cwd(), 'sample_orders.xlsx');
XLSX.writeFile(workbook, outputPath);
console.log(`✅ Archivo Excel de prueba creado en: ${outputPath}`);
