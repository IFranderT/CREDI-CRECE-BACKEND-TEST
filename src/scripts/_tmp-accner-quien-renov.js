require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-19';
const ACNER = 'COB-mq879bqw';

function horaNic(d) {
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const { inicio, fin } = rangoDiaLocal(HOY);

  const [rows] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
            pg.cobrador_id, pg.operador_id, pg.deleted_at,
            c.nombre_completo AS cliente,
            uc.nombre_completo AS cobrador_caja,
            uo.nombre_completo AS operador,
            ro.nombre AS rol_operador
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     LEFT JOIN Roles ro ON ro.id = uo.rol_id
     WHERE pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (
         LOWER(COALESCE(pg.tipo_cobro,'')) = 'renovacion'
         OR pg.id LIKE '23f9cd26%' OR pg.id LIKE '4be262fc%'
         OR pg.id LIKE '01dd09f6%' OR pg.id LIKE '89844e1e%'
         OR pg.id LIKE '8a825abb%' OR pg.id LIKE 'b556a6f8%'
       )
     ORDER BY c.nombre_completo, pg.fecha_pago`,
    [ACNER, inicio, fin]
  );

  console.log(
    JSON.stringify(
      rows.map((r) => ({
        cliente: r.cliente,
        monto: Number(r.monto_pagado),
        tipo: r.tipo_cobro,
        hora_nicaragua: horaNic(r.fecha_pago),
        operador: r.operador,
        rol_operador: r.rol_operador,
        cobrador_caja: r.cobrador_caja,
        registrado_por_admin: Number(r.registrado_por_admin),
        borrado: !!r.deleted_at,
        id: r.id.slice(0, 8),
      })),
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
