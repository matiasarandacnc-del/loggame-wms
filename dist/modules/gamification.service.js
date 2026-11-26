"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GamificationService = exports.ACHIEVEMENTS_CATALOG = exports.TACTICAL_RANKS = void 0;
exports.resolveRank = resolveRank;
const index_1 = require("../db/index");
exports.TACTICAL_RANKS = [
    { level: 1, title: 'Novato de Depósito', minXp: 0, badgeIcon: '🔰', color: '#94a3b8' },
    { level: 2, title: 'Operador Ágil', minXp: 300, badgeIcon: '⚡', color: '#38bdf8' },
    { level: 3, title: 'Especialista en Picking', minXp: 800, badgeIcon: '📦', color: '#4ade80' },
    { level: 4, title: 'Experto Logístico', minXp: 1600, badgeIcon: '⭐', color: '#facc15' },
    { level: 5, title: 'Maestro Operativo', minXp: 3000, badgeIcon: '🏆', color: '#fb923c' },
    { level: 6, title: 'Leyenda LogGame', minXp: 5000, badgeIcon: '👑', color: '#ec4899' }
];
function resolveRank(xp) {
    for (let i = exports.TACTICAL_RANKS.length - 1; i >= 0; i--) {
        if (xp >= exports.TACTICAL_RANKS[i].minXp) {
            return exports.TACTICAL_RANKS[i];
        }
    }
    return exports.TACTICAL_RANKS[0];
}
exports.ACHIEVEMENTS_CATALOG = [
    {
        code: 'FIRST_BLOOD',
        title: 'Primer Escaneo Perfecto',
        description: 'Confirmaste tu primer objetivo con precisión absoluta con tu lector láser.',
        icon: '🎯',
        rewardXp: 100
    },
    {
        code: 'SHARPSHOOTER_10',
        title: 'Puntería Láser 10x',
        description: 'Alcanzaste una racha de 10 confirmaciones consecutivas sin fallas.',
        icon: '⚡',
        rewardXp: 250
    },
    {
        code: 'SPEED_DEMON',
        title: 'Velocidad Récord',
        description: 'Completaste una línea en tiempo récord (<20 segundos).',
        icon: '🏎️',
        rewardXp: 150
    },
    {
        code: 'FLAWLESS_MISSION',
        title: 'Misión Perfecta',
        description: 'Completaste una orden entera con 100% de Energía y cero discrepancias.',
        icon: '🛡️',
        rewardXp: 300
    },
    {
        code: 'VETERAN_5',
        title: 'Maestro de Rutas',
        description: 'Completaste 5 órdenes operativas exitosas.',
        icon: '🏅',
        rewardXp: 500
    },
    {
        code: 'CLARK_TITAN',
        title: 'Titán del Autoelevador',
        description: 'Completaste un traslado de pallet en altura confirmando origen y destino.',
        icon: '🚜',
        rewardXp: 200
    },
    {
        code: 'HAWK_EYE',
        title: 'Ojo de Halcón',
        description: 'Conteo de inventario o auditoría verificado con precisión total.',
        icon: '🦅',
        rewardXp: 250
    }
];
// ============================================================================
// SERVICIO DE GAMIFICACIÓN
// ============================================================================
class GamificationService {
    /**
     * Obtiene o inicializa el perfil de gamificación para un usuario
     */
    static async getOrCreateProfile(userId, tenantId) {
        let res = await index_1.db.query(`SELECT * FROM gamification_profiles WHERE user_id = $1`, [userId]);
        if (res.rows.length === 0) {
            const initialRank = resolveRank(0);
            const insertRes = await index_1.db.query(`INSERT INTO gamification_profiles (
          user_id, tenant_id, xp_points, level, rank_title, health_hp, shield_armor,
          streak_error_zero, total_missions_completed, total_items_scanned, unlocked_achievements, stats
        ) VALUES ($1, $2, 0, 1, $3, 100, 100, 0, 0, 0, '[]'::jsonb, $4)
        RETURNING *`, [
                userId,
                tenantId,
                initialRank.title,
                JSON.stringify({ accuracy_rate: 100, perfect_picks: 0, headshot_scans: 0 })
            ]);
            return insertRes.rows[0];
        }
        return res.rows[0];
    }
    /**
     * Procesa un evento operativo real en el WMS y calcula recompensas tácticas
     */
    static async processActionHook(params) {
        const profile = await this.getOrCreateProfile(params.userId, params.tenantId);
        let xpGain = 0;
        let hpChange = 0;
        let newStreak = Number(profile.streak_error_zero || 0);
        let newMissions = Number(profile.total_missions_completed || 0);
        let newItemsScanned = Number(profile.total_items_scanned || 0);
        let currentHp = Number(profile.health_hp || 100);
        let currentXp = Number(profile.xp_points || 0);
        const existingBadges = Array.isArray(profile.unlocked_achievements)
            ? profile.unlocked_achievements
            : [];
        const newlyUnlocked = [];
        // Lógica por tipo de evento
        switch (params.eventType) {
            case 'SCAN_CONFIRMED': {
                const qty = Number(params.quantity || 1);
                xpGain += 50 + (qty > 5 ? 20 : 0);
                newItemsScanned += qty;
                newStreak += 1;
                // Regenera HP (+5 hasta tope 100)
                hpChange = Math.min(100 - currentHp, 5);
                // Bonus de racha
                if (newStreak >= 5)
                    xpGain += 25;
                if (newStreak >= 10)
                    xpGain += 50;
                // Verificar Logro FIRST_BLOOD
                if (!existingBadges.includes('FIRST_BLOOD')) {
                    existingBadges.push('FIRST_BLOOD');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'FIRST_BLOOD'));
                    xpGain += 100;
                }
                // Verificar Logro SHARPSHOOTER_10
                if (newStreak >= 10 && !existingBadges.includes('SHARPSHOOTER_10')) {
                    existingBadges.push('SHARPSHOOTER_10');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'SHARPSHOOTER_10'));
                    xpGain += 250;
                }
                // Verificar velocidad rápida (< 20 seg)
                if (params.durationSeconds && params.durationSeconds > 0 && params.durationSeconds < 20) {
                    if (!existingBadges.includes('SPEED_DEMON')) {
                        existingBadges.push('SPEED_DEMON');
                        newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'SPEED_DEMON'));
                        xpGain += 150;
                    }
                }
                break;
            }
            case 'SHORTAGE_REPORTED': {
                // Daño táctico: -15 HP (mínimo 10 para no romper la sesión)
                hpChange = -15;
                newStreak = 0; // Se resetea la racha
                xpGain += 10; // Reconocimiento por declarar la verdad operativa
                break;
            }
            case 'TRANSFER_CONFIRMED': {
                xpGain += 150;
                newStreak += 1;
                hpChange = Math.min(100 - currentHp, 10);
                if (!existingBadges.includes('CLARK_TITAN')) {
                    existingBadges.push('CLARK_TITAN');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'CLARK_TITAN'));
                    xpGain += 200;
                }
                break;
            }
            case 'INVENTORY_CONFIRMED': {
                xpGain += 120;
                newStreak += 1;
                if (!existingBadges.includes('HAWK_EYE')) {
                    existingBadges.push('HAWK_EYE');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'HAWK_EYE'));
                    xpGain += 250;
                }
                break;
            }
            case 'ORDER_COMPLETED': {
                newMissions += 1;
                xpGain += 200;
                // Restaurar salud completa por misión cumplida
                hpChange = 100 - currentHp;
                // Verificar Misión Impecable (si terminó con 100 HP)
                if (currentHp >= 95 && !existingBadges.includes('FLAWLESS_MISSION')) {
                    existingBadges.push('FLAWLESS_MISSION');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'FLAWLESS_MISSION'));
                    xpGain += 300;
                }
                // Verificar Veterano (5 misiones)
                if (newMissions >= 5 && !existingBadges.includes('VETERAN_5')) {
                    existingBadges.push('VETERAN_5');
                    newlyUnlocked.push(exports.ACHIEVEMENTS_CATALOG.find(a => a.code === 'VETERAN_5'));
                    xpGain += 500;
                }
                break;
            }
        }
        const finalHp = Math.max(10, Math.min(100, currentHp + hpChange));
        const finalXp = currentXp + xpGain;
        const oldRank = resolveRank(currentXp);
        const newRank = resolveRank(finalXp);
        const leveledUp = newRank.level > oldRank.level;
        // Actualizar en base de datos
        await index_1.db.query(`UPDATE gamification_profiles
       SET xp_points = $1,
           level = $2,
           rank_title = $3,
           health_hp = $4,
           streak_error_zero = $5,
           total_missions_completed = $6,
           total_items_scanned = $7,
           unlocked_achievements = $8,
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $9`, [
            finalXp,
            newRank.level,
            newRank.title,
            finalHp,
            newStreak,
            newMissions,
            newItemsScanned,
            JSON.stringify(existingBadges),
            params.userId
        ]);
        // Registrar en log de eventos de gamificación
        await index_1.db.query(`INSERT INTO gamification_events_log (
        tenant_id, user_id, event_type, xp_earned, hp_delta, mission_order_id, details
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
            params.tenantId,
            params.userId,
            params.eventType,
            xpGain,
            hpChange,
            params.workOrderId || null,
            JSON.stringify({ notes: params.notes, newStreak, leveledUp, newlyUnlocked: newlyUnlocked.map(a => a.code) })
        ]);
        return {
            xpGained: xpGain,
            totalXp: finalXp,
            healthHp: finalHp,
            hpChange,
            streak: newStreak,
            level: newRank.level,
            rankTitle: newRank.title,
            rankBadge: newRank.badgeIcon,
            rankColor: newRank.color,
            leveledUp,
            newlyUnlocked
        };
    }
    /**
     * Leaderboard de Operarios para el Supervisor (Gamemaster Console)
     */
    static async getLeaderboard(tenantId) {
        const res = await index_1.db.query(`SELECT u.id, u.username, u.full_name, u.role, u.status, u.gamification_enabled,
              COALESCE(gp.xp_points, 0) as xp_points,
              COALESCE(gp.level, 1) as level,
              COALESCE(gp.rank_title, 'Recluta Operativo') as rank_title,
              COALESCE(gp.health_hp, 100) as health_hp,
              COALESCE(gp.streak_error_zero, 0) as streak_error_zero,
              COALESCE(gp.total_missions_completed, 0) as total_missions_completed,
              COALESCE(gp.total_items_scanned, 0) as total_items_scanned,
              COALESCE(gp.unlocked_achievements, '[]'::jsonb) as unlocked_achievements
       FROM users u
       LEFT JOIN gamification_profiles gp ON u.id = gp.user_id
       WHERE u.tenant_id = $1 AND u.role != 'SUPERADMIN'
       ORDER BY gp.xp_points DESC NULLS LAST, gp.total_missions_completed DESC`, [tenantId]);
        return res.rows.map((row, index) => {
            const rankInfo = resolveRank(row.xp_points);
            return {
                position: index + 1,
                id: row.id,
                username: row.username,
                fullName: row.full_name,
                role: row.role,
                status: row.status,
                gamificationEnabled: Boolean(row.gamification_enabled),
                xpPoints: Number(row.xp_points),
                level: rankInfo.level,
                rankTitle: rankInfo.title,
                badgeIcon: rankInfo.badgeIcon,
                color: rankInfo.color,
                healthHp: Number(row.health_hp),
                streak: Number(row.streak_error_zero),
                missionsCompleted: Number(row.total_missions_completed),
                itemsScanned: Number(row.total_items_scanned),
                achievementsCount: Array.isArray(row.unlocked_achievements) ? row.unlocked_achievements.length : 0
            };
        });
    }
    /**
     * KPIs tácticos globales para el Supervisor / Gamemaster
     */
    static async getGamemasterKpis(tenantId) {
        const statsRes = await index_1.db.query(`SELECT 
         COUNT(DISTINCT u.id) as total_operators,
         COUNT(DISTINCT CASE WHEN u.gamification_enabled = true THEN u.id END) as gamified_operators,
         COALESCE(SUM(gp.xp_points), 0) as total_xp_generated,
         COALESCE(AVG(gp.health_hp), 100)::numeric(10,1) as avg_team_health,
         COALESCE(SUM(gp.total_missions_completed), 0) as total_missions_completed,
         COALESCE(SUM(gp.total_items_scanned), 0) as total_items_scanned,
         COALESCE(MAX(gp.streak_error_zero), 0) as highest_streak
       FROM users u
       LEFT JOIN gamification_profiles gp ON u.id = gp.user_id
       WHERE u.tenant_id = $1 AND u.role != 'SUPERADMIN'`, [tenantId]);
        // Alerta de cuellos de botella: Operarios con HP < 50 o trabados
        const bottlenecksRes = await index_1.db.query(`SELECT u.username, u.full_name, u.role, gp.health_hp, gp.streak_error_zero,
              wo.order_number, wo.started_at,
              EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - wo.started_at))::int as seconds_in_task
       FROM users u
       JOIN gamification_profiles gp ON u.id = gp.user_id
       LEFT JOIN work_orders wo ON wo.assigned_user_id = u.id AND wo.status = 'IN_PROGRESS'
       WHERE u.tenant_id = $1 AND (gp.health_hp <= 50 OR (wo.started_at IS NOT NULL AND EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - wo.started_at)) > 900))
       LIMIT 5`, [tenantId]);
        return {
            overview: statsRes.rows[0] || {},
            bottlenecks: bottlenecksRes.rows || []
        };
    }
    /**
     * Asistente IA ("Coach LogGame") - Coach y Guía Táctico del Almacén con Base de Conocimientos
     */
    static async consultCommander(params) {
        const cleanQuestion = (params.question || '').trim().toLowerCase();
        const role = (params.role || 'PICKER').toUpperCase();
        const loc = params.activeLocation || 'Rack Activo';
        const sku = params.activeSku || 'Ítem actual';
        // Base de conocimiento del Coach LogGame
        let coachTitle = '🎧 [COACH LOGGAME]';
        let responseText = '';
        let tacticalTip = '';
        let audioPriority = 'NORMAL';
        if (cleanQuestion.includes('peso') || cleanQuestion.includes('pesado') || cleanQuestion.includes('kilo') || cleanQuestion.includes('ergonom')) {
            responseText = `¡Atención de ergonomía! La norma de seguridad prohíbe levantar más de 25 kg de forma manual. Si el bulto o SKU supera ese peso, detén el movimiento y solicita apoyo de un compañero o de un autoelevador Clarkista. ¡Cuidemos la salud postural ante todo!`;
            tacticalTip = 'Regla LogGame: Cargas > 25 kg requieren elevación mecánica.';
        }
        else if (cleanQuestion.includes('venc') || cleanQuestion.includes('fefo') || cleanQuestion.includes('fecha') || cleanQuestion.includes('caduc')) {
            responseText = `¡Atento a la rotación! Para ítems con vencimiento aplicamos regla estricta FEFO. Debes tomar siempre el lote que venza primero (First Expired, First Out). La fecha sugerida por el sistema está en el envase. Si ves un lote vencido en rack, repórtalo como quiebre.`;
            tacticalTip = 'Estrategia FEFO: Primero lo que primero vence.';
        }
        else if (cleanQuestion.includes('faltan') || cleanQuestion.includes('no hay') || cleanQuestion.includes('quiebre') || cleanQuestion.includes('rotur') || cleanQuestion.includes('dañ')) {
            responseText = `¡Entendido! Si en la coordenada ${loc} no encuentras las unidades requeridas de ${sku}, marca la cantidad que encontraste o 0 y pulsa "No hay stock / Faltante". El sistema disparará una reposición automática en altura para el autoelevador. ¡Avanza al siguiente ítem!`;
            tacticalTip = 'Regla de Faltantes: Todo reporte veraz genera reposición automática.';
        }
        else if (cleanQuestion.includes('frio') || cleanQuestion.includes('temperatura') || cleanQuestion.includes('termolabil') || cleanQuestion.includes('farma')) {
            responseText = `¡Prioridad de frío! Los ítems farmacéuticos y perecederos refrigerados tienen un límite máximo de 15 minutos en muelle antes de ingresar a cámara de frío (2°C a 8°C). Confirma la línea y deposítalo de inmediato en la zona térmica.`;
            tacticalTip = 'Cadena de Frío: Traslado inmediato a cámara térmica.';
        }
        else if (cleanQuestion.includes('pasillo') || cleanQuestion.includes('ubicacion') || cleanQuestion.includes('donde') || cleanQuestion.includes('como llego')) {
            responseText = `¡Guía de navegación! La coordenada ${loc} se lee: Pasillo, Rack y Nivel de altura. Avanza por la nave principal, ubica el número de pasillo y escanea el código del rack con tu lector láser para sumar puntos de precisión.`;
            tacticalTip = 'Navegación: Formato estándar [Pasillo]-[Rack]-[Nivel].';
        }
        else if (cleanQuestion.includes('autoelevador') || cleanQuestion.includes('clark') || cleanQuestion.includes('pallet') || cleanQuestion.includes('altura')) {
            responseText = `¡Operador de autoelevador! Todo movimiento de pallet en altura se confirma en 2 pasos: Escaneo OUT en rack de origen al tomar la carga, y escaneo IN en rack de destino al depositar. ¡Velocidad máxima en pasillo: 10 km/h y tocar bocina en las esquinas!`;
            tacticalTip = 'Protocolo Clark: Escaneo OUT al subir, escaneo IN al bajar.';
        }
        else if (cleanQuestion.includes('despacho') || cleanQuestion.includes('remito') || cleanQuestion.includes('camion') || cleanQuestion.includes('muelle')) {
            responseText = `¡Controlador de Despacho! Para liberar el transporte debes validar el 100% de los bultos asociados al pedido. Tras verificar el lote y precintos, el sistema generará el Remito Digital de salida con QR.`;
            tacticalTip = 'Despacho Seguro: Control de bultos completo antes de remito.';
        }
        else {
            responseText = `¡Hola, operador! Tu objetivo actual es completar la tarea en ${loc} para el SKU ${sku}. Mantén un buen ritmo, escanea la ubicación con tu lector láser para sumar XP y subir de nivel. Si tienes dudas, pregúntame por: 'peso', 'vencimiento', 'faltante' o 'ubicación'. ¡Buen turno de trabajo!`;
            tacticalTip = 'Consejo: Mantén tu racha de escaneos sin error para ganar más XP.';
        }
        return {
            coachTitle,
            response: responseText,
            tacticalTip,
            audioPriority,
            operatorRole: role,
            timestamp: new Date().toISOString()
        };
    }
}
exports.GamificationService = GamificationService;
