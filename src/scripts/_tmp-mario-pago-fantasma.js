require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const [rows] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.deleted_at,
            pg.registrado_por_admin, pg.cobrador_id, pg.operador_id,
            uc.nombre_completo AS cobrador, uo.nombre_completo AS operador
     FROM Pagos pg
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pg.prestamo_id = '7f0607e5-29e3-41cd-a485-a8b3be16314c'
     ORDER BY pg.fecha_pago`
  );
  console.log(
    JSON.stringify(
      rows.map((r) => ({
        id: r.id,
        monto: Number(r.monto_pagado),
        fecha_pago: r.fecha_pago,
        hora_nicaragua: new Date(r.fecha_pago).toLocaleString('es-NI', {
          timeZone: 'America/Managua',
          hour12: true,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        tipo: r.tipo_cobro,
        cobrador: r.cobrador,
        operador: r.operador,
        admin: Number(r.registrado_por_admin),
        borrado: !!r.deleted_at,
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
