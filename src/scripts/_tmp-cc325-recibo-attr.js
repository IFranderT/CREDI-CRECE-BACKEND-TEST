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
    `SELECT pg.id, pg.cobrador_id, pg.operador_id, pg.registrado_por_admin,
            pg.monto_pagado, pg.fecha_pago,
            uc.nombre_completo AS cobrador_nombre,
            uo.nombre_completo AS operador_nombre,
            ua.nombre_completo AS asignado_ruta,
            COALESCE(uc.nombre_completo, uo.nombre_completo) AS coalesce_como_abonos
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     LEFT JOIN Usuarios ua ON ua.id = c.cobrador_id
     WHERE UPPER(pg.id) LIKE '1470CC58%'`
  );
  console.log(JSON.stringify(rows, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
