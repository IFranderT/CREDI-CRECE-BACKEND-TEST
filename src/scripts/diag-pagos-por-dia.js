require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');

(async () => {
  const stats = await query(
    `SELECT DATE(fecha_pago) AS d, COUNT(*) AS n, SUM(monto_pagado) AS t
     FROM Pagos WHERE deleted_at IS NULL
     GROUP BY DATE(fecha_pago) ORDER BY d DESC LIMIT 15`
  );
  console.log('Pagos por día:', stats);

  const admin = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS t
     FROM Pagos WHERE deleted_at IS NULL AND registrado_por_admin = 1`
  );
  console.log('Pagos registrados por admin (histórico):', admin[0]);

  const recientes = await query(
    `SELECT pg.fecha_pago, pg.monto_pagado, pg.registrado_por_admin, u.email, c.nombre_completo
     FROM Pagos pg
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= '2026-06-28'
     ORDER BY pg.fecha_pago DESC`
  );
  console.log('Pagos desde 2026-06-28:', recientes.length);

  const cierres = await query('SELECT COUNT(*) AS n FROM Cierre_Caja WHERE deleted_at IS NULL');
  const gestiones = await query('SELECT COUNT(*) AS n FROM Gestiones_No_Pago WHERE deleted_at IS NULL');
  console.log('Cierres caja (total histórico):', cierres[0]);
  console.log('Gestiones no pago (total):', gestiones[0]);

  const porCob = await query(
    `SELECT u.email, COUNT(p.id) AS n, COALESCE(SUM(p.monto_pagado),0) AS t
     FROM Pagos p
     JOIN Usuarios u ON u.id = p.cobrador_id
     WHERE p.deleted_at IS NULL
     GROUP BY u.email`
  );
  console.log('Pagos históricos por cobrador:', porCob);

  await pool.end();
})();
