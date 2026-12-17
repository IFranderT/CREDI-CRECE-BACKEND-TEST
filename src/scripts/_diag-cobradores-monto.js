require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');
const { rangoPeriodoLocal } = require('../utils/fechasSql');

(async () => {
  const { inicio, fin } = rangoPeriodoLocal('2026-09-01', '2026-09-30');
  console.log({ inicio, fin });

  const malo = await query(
    `SELECT u.nombre_completo AS cobrador,
            COUNT(DISTINCT p.id) AS pagos,
            COALESCE(SUM(p.monto_pagado),0) AS monto_malo,
            COUNT(DISTINCT g.id) AS gestiones
     FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     LEFT JOIN Pagos p ON p.cobrador_id = u.id AND p.deleted_at IS NULL AND p.fecha_pago >= ? AND p.fecha_pago < ?
     LEFT JOIN Gestiones_No_Pago g ON g.cobrador_id = u.id AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
     WHERE r.nombre = 'COBRADOR' AND u.deleted_at IS NULL
     GROUP BY u.id, u.nombre_completo`,
    [inicio, fin, inicio, fin]
  );

  const bueno = await query(
    `SELECT u.nombre_completo AS cobrador,
            COALESCE(pg.pagos, 0) AS pagos,
            COALESCE(pg.monto_cobrado, 0) AS monto_bueno,
            COALESCE(gn.gestiones_no_pago, 0) AS gestiones
     FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     LEFT JOIN (
       SELECT cobrador_id, COUNT(*) AS pagos, SUM(monto_pagado) AS monto_cobrado
       FROM Pagos
       WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       GROUP BY cobrador_id
     ) pg ON pg.cobrador_id = u.id
     LEFT JOIN (
       SELECT cobrador_id, COUNT(*) AS gestiones_no_pago
       FROM Gestiones_No_Pago
       WHERE fecha_gestion >= ? AND fecha_gestion < ?
       GROUP BY cobrador_id
     ) gn ON gn.cobrador_id = u.id
     WHERE r.nombre = 'COBRADOR' AND u.deleted_at IS NULL
     ORDER BY monto_bueno DESC`,
    [inicio, fin, inicio, fin]
  );

  console.log('MALO (cartesian):', malo);
  console.log('BUENO (subqueries):', bueno);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
