import * as XLSX from 'xlsx';
import path from 'path';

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

const outputPath = path.resolve(process.cwd(), 'sample_orders.xlsx');
XLSX.writeFile(workbook, outputPath);

console.log(`✅ Archivo Excel de prueba creado en: ${outputPath}`);
