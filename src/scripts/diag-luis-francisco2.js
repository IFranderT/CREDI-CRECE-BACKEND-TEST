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

  const pidL = '8d26c327-5140-49c9-a2d8-e02675fc6a21';
  const [cuotasL] = await conn.query(
    `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') fecha, estado, monto_programado, monto_pagado
     FROM Cuotas_Calendario WHERE prestamo_id=? AND deleted_at IS NULL AND fecha_programada >= '2026-07-01'
     ORDER BY fecha_programada`, [pidL]);
  console.log('Luis jul+:', JSON.stringify(cuotasL, null, 2));

  const [pendL] = await conn.query(
    `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') fecha, estado, monto_programado, monto_pagado
     FROM Cuotas_Calendario WHERE prestamo_id=? AND estado IN ('Programada','Parcial')
     ORDER BY fecha_programada LIMIT 8`, [pidL]);
  console.log('Luis pendientes:', JSON.stringify(pendL, null, 2));

  const [cuotaAnt] = await conn.query(
    `SELECT * FROM Cuotas_Calendario WHERE id='e59c7299-01d3-4744-8390-ba89199b51ee'`, []);
  console.log('Luis cuota anticipo:', JSON.stringify(cuotaAnt, null, 2));

  const fp = '1226a281-56cc-40d5-8f12-72530d489bc3';
  const [p] = await conn.query(`SELECT * FROM Prestamos WHERE id=?`, [fp]);
  console.log('Francisco prestamo:', JSON.stringify(p[0], null, 2));

  const [hist] = await conn.query(
    `SELECT * FROM Historial_Prorrogas WHERE prestamo_id=? ORDER BY created_at DESC`, [fp]);
  console.log('Francisco historial:', JSON.stringify(hist, null, 2));

  const [sumC] = await conn.query(
    `SELECT SUM(monto_programado) t_prog, SUM(monto_pagado) t_pag, COUNT(*) n,
            SUM(CASE WHEN estado IN ('Programada','Parcial') THEN GREATEST(0,monto_programado-monto_pagado) ELSE 0 END) saldo_cuotas
     FROM Cuotas_Calendario WHERE prestamo_id=? AND deleted_at IS NULL`, [fp]);
  console.log('Francisco cuotas:', sumC[0]);

  // Expected original total for 6000, 22 weeks, 45% rate
  const cap = 6000;
  const tasa = 0.45;
  const totalEsp = cap * (1 + tasa);
  console.log('Francisco total esperado 45%:', totalEsp);

  await conn.end();
})().catch((e) => { console.error(e); process.exit(1); });
