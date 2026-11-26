"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PICKING_STRATEGIES = void 0;
exports.getPickingStrategySqlOrderBy = getPickingStrategySqlOrderBy;
exports.sortQuantsByStrategy = sortQuantsByStrategy;
exports.PICKING_STRATEGIES = {
    FIFO: {
        code: 'FIFO',
        name: 'FIFO (First In, First Out)',
        shortDescription: 'Lote más antiguo primero',
        description: 'Prioriza la rotación de mercadería por orden cronológico de ingreso al depósito.',
        badgeColor: 'blue',
        icon: 'clock',
        isDefault: true
    },
    FEFO: {
        code: 'FEFO',
        name: 'FEFO (First Expired, First Out)',
        shortDescription: 'Vencimiento más próximo',
        description: 'Prioriza los lotes cuya fecha de caducidad o vencimiento esté más cercana a expirar.',
        badgeColor: 'amber',
        icon: 'alert-triangle'
    },
    LIFO: {
        code: 'LIFO',
        name: 'LIFO (Last In, First Out)',
        shortDescription: 'Lote más reciente primero',
        description: 'Prioriza la salida de los últimos lotes ingresados al depósito (almacenamiento en profundidad).',
        badgeColor: 'purple',
        icon: 'history'
    },
    LOCATION_OPTIMAL: {
        code: 'LOCATION_OPTIMAL',
        name: 'Recorrido Mínimo de Picking',
        shortDescription: 'Coordenada y pasillo óptimo',
        description: 'Prioriza la extracción según la secuencia física de los pasillos (Sort fld pick) para reducir metros recorridos.',
        badgeColor: 'emerald',
        icon: 'compass'
    },
    MANUAL: {
        code: 'MANUAL',
        name: 'Selección Libre / Manual',
        shortDescription: 'Elección libre por operario',
        description: 'Muestra todos los lotes disponibles sin imponer orden estricto para que el operario o supervisor decida en el momento.',
        badgeColor: 'slate',
        icon: 'hand'
    }
};
/**
 * Genera la cláusula SQL ORDER BY adecuada según la estrategia de picking seleccionada
 */
function getPickingStrategySqlOrderBy(strategy = 'FIFO') {
    switch (strategy.toUpperCase()) {
        case 'FEFO':
            return 's.expiry_date ASC NULLS LAST, s.last_movement_at ASC';
        case 'FIFO':
            return 's.last_movement_at ASC, b.picking_sort_order ASC';
        case 'LIFO':
            return 's.last_movement_at DESC, s.total_qty DESC';
        case 'LOCATION_OPTIMAL':
            return 'b.picking_sort_order ASC, b.location_code ASC, s.total_qty DESC';
        case 'MANUAL':
        default:
            return 's.total_qty DESC, s.last_movement_at ASC';
    }
}
/**
 * Ordena un arreglo de quants en memoria según la estrategia activa
 */
function sortQuantsByStrategy(quants, strategy = 'FIFO') {
    const list = [...quants];
    const strat = strategy.toUpperCase();
    return list.sort((a, b) => {
        if (strat === 'FEFO') {
            const expA = a.expiry_date ? new Date(a.expiry_date).getTime() : Infinity;
            const expB = b.expiry_date ? new Date(b.expiry_date).getTime() : Infinity;
            if (expA !== expB)
                return expA - expB;
        }
        else if (strat === 'FIFO') {
            const dateA = a.last_movement_at ? new Date(a.last_movement_at).getTime() : 0;
            const dateB = b.last_movement_at ? new Date(b.last_movement_at).getTime() : 0;
            if (dateA !== dateB)
                return dateA - dateB;
        }
        else if (strat === 'LIFO') {
            const dateA = a.last_movement_at ? new Date(a.last_movement_at).getTime() : 0;
            const dateB = b.last_movement_at ? new Date(b.last_movement_at).getTime() : 0;
            if (dateA !== dateB)
                return dateB - dateA;
        }
        else if (strat === 'LOCATION_OPTIMAL') {
            const sortA = Number(a.picking_sort_order || 9999);
            const sortB = Number(b.picking_sort_order || 9999);
            if (sortA !== sortB)
                return sortA - sortB;
            return String(a.location_code || '').localeCompare(String(b.location_code || ''));
        }
        // Manual / default por mayor cantidad disponible
        const availA = Number(a.available_qty ?? a.total_qty ?? 0);
        const availB = Number(b.available_qty ?? b.total_qty ?? 0);
        return availB - availA;
    });
}
