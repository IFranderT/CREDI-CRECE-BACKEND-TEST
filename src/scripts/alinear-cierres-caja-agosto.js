/**
 * Alinea Cierre_Caja de agosto con SUM(Pagos) del día (hora Nicaragua).
 * Crea los que faltan y corrige descuadres.
 *
 *   node src/scripts/alinear-cierres-caja-agosto.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { pool, query } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const DESDE = '2026-08-01';
const HASTA = '2026-08-18';
const TOL = 1.01;
const money = (n) => Number(Number(n || 0).toFixed(2));

function diasISO(desde, hasta) {
  const out = [];
  const d0 = new Date(`${desde}T12:00:00`);
  const d1 = new Date(`${hasta}T12:00:00`);
  for (let d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

(async () => {
  const creados = [];
  const ajustados = [];
  const ok = [];
  const errores = [];

  for (const dia of diasISO(DESDE, HASTA)) {
    const { inicio, fin } = rangoDiaLocal(dia);
    const grupos = await query(
      `SELECT pg.cobrador_id AS uid, u.nombre_completo AS nombre,
              COUNT(*) AS n, COALESCE(SUM(pg.monto_pagado), 0) AS monto
       FROM Pagos pg
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE pg.deleted_at IS NULL AND pg.cobrador_id IS NOT NULL
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       GROUP BY pg.cobrador_id, u.nombre_completo`,
      [inicio, fin]
    );

    for (const g of grupos) {
      const monto = money(g.monto);
      const n = Number(g.n);
      if (!g.uid || monto <= 0) continue;
      try {
        const existente = await query(
          `SELECT id, monto_efectivo, transacciones, observaciones
           FROM Cierre_Caja
           WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
           LIMIT 1`,
          [g.uid, dia]
        );
        if (!existente.length) {
          const id = uuidv4();
          const obs = `Cierre alineado a cobros nube (${dia}). ${g.nombre || g.uid}`;
          await query(
            `INSERT INTO Cierre_Caja (
               id, cobrador_id, fecha_cierre, monto_efectivo, transacciones,
               observaciones, latitud, longitud, is_synced
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1)`,
            [id, g.uid, `${dia} 18:00:00`, monto, n, obs]
          );
          creados.push({ dia, cobrador: g.nombre, monto, n, id });
          continue;
        }
        const c = existente[0];
        const monC = money(c.monto_efectivo);
        const nC = Number(c.transacciones);
        if (Math.abs(monC - monto) <= TOL && nC === n) {
          ok.push({ dia, cobrador: g.nombre, monto, n });
          continue;
        }
        const obs = `${c.observaciones || ''} | Ajuste ${dia}: ${monC}/${nC} → ${monto}/${n}`.trim();
        await query(
          `UPDATE Cierre_Caja
           SET monto_efectivo = ?, transacciones = ?, observaciones = ?, is_synced = 1, updated_at = NOW()
           WHERE id = ?`,
          [monto, n, obs.slice(0, 500), c.id]
        );
        ajustados.push({
          dia,
          cobrador: g.nombre,
          antes: { monto: monC, n: nC },
          ahora: { monto, n },
        });
      } catch (e) {
        errores.push({ dia, cobrador: g.nombre, error: e.message });
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        creados,
        ajustados,
        ya_ok: ok.length,
        errores,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
