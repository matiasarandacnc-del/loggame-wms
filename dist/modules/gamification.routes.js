"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = require("../middleware/auth");
const gamification_service_1 = require("./gamification.service");
const index_1 = require("../db/index");
const router = (0, express_1.Router)();
// ============================================================================
// 1. Obtener Perfil de Gamificación del Operario Conectado
// ============================================================================
router.get('/profile', auth_1.authMiddleware, async (req, res) => {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    try {
        const profile = await gamification_service_1.GamificationService.getOrCreateProfile(userId, tenantId);
        // Obtener catálogo completo de logros con indicación de cuáles tiene desbloqueados
        const unlockedCodes = Array.isArray(profile.unlocked_achievements)
            ? profile.unlocked_achievements
            : [];
        const achievements = gamification_service_1.ACHIEVEMENTS_CATALOG.map(ach => ({
            ...ach,
            unlocked: unlockedCodes.includes(ach.code)
        }));
        const userRes = await index_1.db.query('SELECT gamification_enabled FROM users WHERE id = $1', [userId]);
        const gamificationEnabled = Boolean(userRes.rows[0]?.gamification_enabled);
        res.json({
            profile: {
                ...profile,
                gamification_enabled: gamificationEnabled
            },
            gamificationEnabled,
            ranksCatalog: gamification_service_1.TACTICAL_RANKS,
            achievements
        });
    }
    catch (error) {
        console.error('Error obteniendo perfil de gamificación:', error);
        res.status(500).json({ error: 'Error obteniendo perfil táctico de gamificación.' });
    }
});
// ============================================================================
// 2. Leaderboard del Tenant (Ranking de Operarios por XP y Desempeño)
// ============================================================================
router.get('/leaderboard', auth_1.authMiddleware, async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const leaderboard = await gamification_service_1.GamificationService.getLeaderboard(tenantId);
        res.json(leaderboard);
    }
    catch (error) {
        console.error('Error obteniendo leaderboard:', error);
        res.status(500).json({ error: 'Error obteniendo ranking de operarios.' });
    }
});
// ============================================================================
// 3. Consola del Supervisor ("Gamemaster") - KPIs y Radar de Cuellos de Botella
// ============================================================================
router.get('/gamemaster-kpis', auth_1.authMiddleware, (0, auth_1.requireRole)(['CENTRAL', 'SUPERADMIN', 'INVENTORY_LEAD']), async (req, res) => {
    const tenantId = req.user.tenantId;
    try {
        const data = await gamification_service_1.GamificationService.getGamemasterKpis(tenantId);
        res.json(data);
    }
    catch (error) {
        console.error('Error obteniendo KPIs de Gamemaster:', error);
        res.status(500).json({ error: 'Error obteniendo métricas de gamificación.' });
    }
});
// ============================================================================
// 4. Toggle del Modo Gamificado por Usuario (Activar / Desactivar Modo Juego)
// ============================================================================
router.post('/toggle-mode', auth_1.authMiddleware, (0, auth_1.requireRole)(['CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const { targetUserId, enabled } = req.body;
    if (!targetUserId || enabled === undefined) {
        res.status(400).json({ error: 'Debe especificar targetUserId y el valor booleano enabled.' });
        return;
    }
    try {
        const updateRes = await index_1.db.query(`UPDATE users 
       SET gamification_enabled = $1 
       WHERE id = $2 AND tenant_id = $3
       RETURNING id, username, full_name, role, gamification_enabled`, [Boolean(enabled), targetUserId, req.user.tenantId]);
        if (updateRes.rows.length === 0) {
            res.status(404).json({ error: 'Usuario no encontrado en su empresa.' });
            return;
        }
        const updatedUser = updateRes.rows[0];
        // Asegurar que el usuario tenga su perfil inicial creado
        if (Boolean(enabled)) {
            await gamification_service_1.GamificationService.getOrCreateProfile(targetUserId, req.user.tenantId);
        }
        res.json({
            message: `Modo Táctico / Gamificación ${enabled ? 'ACTIVADO' : 'DESACTIVADO'} para ${updatedUser.full_name}.`,
            user: updatedUser
        });
    }
    catch (error) {
        console.error('Error al conmutar modo juego:', error);
        res.status(500).json({ error: 'Error al cambiar modo de gamificación.' });
    }
});
// ============================================================================
// 5. Asistente IA ("El Comandante") - Consulta Táctica por Voz / Texto
// ============================================================================
router.post('/commander/ask', auth_1.authMiddleware, async (req, res) => {
    const userId = req.user.id;
    const tenantId = req.user.tenantId;
    const { question, activeOrderNumber, activeLocation, activeSku } = req.body;
    if (!question || String(question).trim().length === 0) {
        res.status(400).json({ error: 'Debe formular una consulta para El Comandante.' });
        return;
    }
    try {
        const consultation = await gamification_service_1.GamificationService.consultCommander({
            userId,
            tenantId,
            question: String(question),
            role: req.user.role,
            activeOrderNumber,
            activeLocation,
            activeSku
        });
        res.json(consultation);
    }
    catch (error) {
        console.error('Error consultando a El Comandante:', error);
        res.status(500).json({ error: 'El canal de radio táctico no respondió. Intente de nuevo.' });
    }
});
exports.default = router;
