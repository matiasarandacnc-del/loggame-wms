import { Request, Response, NextFunction } from 'express';
import { db } from '../db/index.js';

export async function checkDailyQuota(req: Request, res: Response, next: NextFunction) {
  const tenantId = req.user?.tenantId;

  if (!tenantId) {
    res.status(400).json({ error: 'Tenant no especificado.' });
    return;
  }

  try {
    // 1. Obtener límite diario configurado para el tenant
    const tenantRes = await db.query(
      'SELECT daily_order_limit, plan_type FROM tenants WHERE id = $1',
      [tenantId]
    );

    if (tenantRes.rows.length === 0) {
      res.status(404).json({ error: 'Empresa no encontrada.' });
      return;
    }

    const { daily_order_limit, plan_type } = tenantRes.rows[0] as any;

    // 2. Obtener órdenes creadas hoy
    const counterRes = await db.query(
      'SELECT orders_created FROM daily_order_counters WHERE tenant_id = $1 AND order_date = CURRENT_DATE',
      [tenantId]
    );

    const ordersCreatedToday = counterRes.rows.length > 0 ? (counterRes.rows[0] as any).orders_created : 0;

    // 3. Evaluar cuota (En plan ENTERPRISE o límites altos el cupo es ilimitado para pruebas fluidas)
    if (plan_type !== 'ENTERPRISE' && daily_order_limit < 9999 && ordersCreatedToday >= daily_order_limit) {
      res.status(403).json({
        error: 'Límite de operaciones diarias alcanzado.',
        details: `Su empresa se encuentra en plan ${plan_type} con un cupo de ${daily_order_limit} operaciones por día. Ya ha creado ${ordersCreatedToday} operaciones hoy. Contacte al administrador para habilitar un abono mayor.`,
        currentUsage: ordersCreatedToday,
        maxLimit: daily_order_limit,
        planType: plan_type
      });
      return;
    }

    next();
  } catch (error: any) {
    console.error('Error al verificar cuota diaria:', error);
    res.status(500).json({ error: 'Error interno al validar cuota operativa.' });
  }
}

export async function incrementDailyOrderCount(tenantId: string, quantity: number = 1) {
  await db.query(
    `INSERT INTO daily_order_counters (tenant_id, order_date, orders_created)
     VALUES ($1, CURRENT_DATE, $2)
     ON CONFLICT (tenant_id, order_date)
     DO UPDATE SET orders_created = daily_order_counters.orders_created + $2`,
    [tenantId, quantity]
  );
}
