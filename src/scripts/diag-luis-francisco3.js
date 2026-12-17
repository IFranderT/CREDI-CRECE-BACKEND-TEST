require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const pid = '8d26c327-5140-49c9-a2d8-e02675fc6a21';
  const [h] = await conn.query(
    `SELECT id, cuota_id, DATE_FORMAT(fecha_original,'%Y-%m-%d') fo,
            DATE_FORMAT(fecha_anticipo,'%Y-%m-%d') fa, estado, comentario, created_at
     FROM Historial_Anticipos WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY created_at DESC`,
    [pid]
  );
  console.log('Luis historial:', JSON.stringify(h, null, 2));

  const fp = '1226a281-56cc-40d5-8f12-72530d489bc3';
  for (const tbl of ['Historial_Negociaciones', 'Negociaciones_Log', 'Historial_Prorrogas']) {
    try {
      const [r] = await conn.query(`SELECT * FROM ${tbl} WHERE prestamo_id=? LIMIT 3`, [fp]);
      if (r.length) console.log(tbl + ':', JSON.stringify(r, null, 2));
    } catch (e) {
      console.log(tbl + ': (no existe o error)', e.message);
    }
  }

  const [pagos] = await conn.query(
    `SELECT COUNT(*) n, SUM(monto_pagado) t FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL`,
    [fp]
  );
  console.log('Francisco pagos:', pagos[0]);

  const [cuotas] = await conn.query(
    `SELECT SUM(monto_programado) prog, SUM(monto_pagado) pag,
            SUM(CASE WHEN estado IN ('Programada','Parcial') THEN GREATEST(0,monto_programado-monto_pagado) ELSE 0 END) pend
     FROM Cuotas_Calendario WHERE prestamo_id=? AND deleted_at IS NULL`,
    [fp]
  );
  console.log('Francisco cuotas:', cuotas[0]);

  const cap = 6000;
  const tasa = 0.45;
  console.log('Total original esperado (cap*tasa):', cap * (1 + tasa));

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
