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

  const [r] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, pg.operador_id,
            pg.registrado_por_admin, pg.tipo_cobro,
            c.id AS cliente_id, c.nombre_completo, c.cobrador_id AS cartera_cliente,
            u.nombre_completo AS quien_cobro,
            uc.nombre_completo AS cobrador_de_cartera
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uc ON uc.id = c.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND DATE(pg.fecha_pago) = '2026-10-15'
       AND c.nombre_completo LIKE '%LETICIA%CASCO%'`
  );
  console.log('=== pago Maria Leticia ===');
  console.log(JSON.stringify(r, null, 2));

  const [a] = await p.query(
    `SELECT 'por_quien_cobro_Accner' AS modo, COALESCE(SUM(pg.monto_pagado),0) tot, COUNT(*) n
     FROM Pagos pg
     WHERE pg.deleted_at IS NULL AND DATE(pg.fecha_pago)='2026-10-15' AND pg.cobrador_id='COB-mq879bqw'
     UNION ALL
     SELECT 'por_cartera_cliente_Accner', COALESCE(SUM(pg.monto_pagado),0), COUNT(*)
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id=pg.prestamo_id
     JOIN Clientes c ON c.id=pr.cliente_id
     WHERE pg.deleted_at IS NULL AND DATE(pg.fecha_pago)='2026-10-15' AND c.cobrador_id='COB-mq879bqw'
     UNION ALL
     SELECT 'Supervisora_hoy', COALESCE(SUM(pg.monto_pagado),0), COUNT(*)
     FROM Pagos pg
     WHERE pg.deleted_at IS NULL AND DATE(pg.fecha_pago)='2026-10-15' AND pg.cobrador_id='USER-SUP-1'`
  );
  console.log('=== totales ===');
  console.log(a);

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
