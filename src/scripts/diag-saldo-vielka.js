require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');

(async () => {
  const cob = await query(`SELECT id FROM Usuarios WHERE email = 'cobrador1' LIMIT 1`);
  const cobId = cob[0]?.id;
  const rows = await query(
    `SELECT c.id AS cliente_id, c.nombre_completo, p.id AS prestamo_id, p.saldo_pendiente,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE c.cobrador_id = ? AND p.estado = 'Activo' AND p.deleted_at IS NULL
       AND (p.saldo_pendiente BETWEEN 12800 AND 13600
            OR ABS(p.saldo_pendiente - 12922) < 1
            OR ABS(p.saldo_pendiente - 13272) < 1)
     ORDER BY p.saldo_pendiente DESC`,
    [cobId]
  );
  console.log('Prestamos saldo ~12922/13272:', rows);

  const pagosHoy = await query(
    `SELECT pg.id, pg.monto_pagado, pg.prestamo_id, c.id AS cliente_id, c.nombre_completo, pg.fecha_pago
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = ? AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= '2026-07-01 06:00:00'
     ORDER BY pg.fecha_pago DESC LIMIT 30`,
    [cobId]
  );
  console.log('Pagos recientes Vielka:', pagosHoy);

  const diff350 = await query(
    `SELECT c.id, c.nombre_completo, p.id AS prestamo_id, p.saldo_pendiente,
            p.monto_total_pagar,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos WHERE prestamo_id = p.id AND deleted_at IS NULL) AS sum_pagos,
            p.monto_total_pagar - (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos WHERE prestamo_id = p.id AND deleted_at IS NULL) AS saldo_calc
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE c.cobrador_id = ? AND p.estado = 'Activo' AND p.deleted_at IS NULL
       AND ABS(p.saldo_pendiente - (
         p.monto_total_pagar - (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos WHERE prestamo_id = p.id AND deleted_at IS NULL)
       )) > 0.5
     LIMIT 20`,
    [cobId]
  );
  console.log('Saldos inconsistentes con pagos:', diff350);

  await pool.end();
})();
