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

  const [luis] = await conn.query(`
    SELECT p.id, p.dias_de_cobro, p.periodicidad, c.nombre_completo,
      cc.id cuota_id, DATE_FORMAT(cc.fecha_programada,'%Y-%m-%d') fecha, cc.estado, cc.updated_at,
      cc.monto_programado, cc.monto_pagado
    FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
    JOIN Cuotas_Calendario cc ON cc.prestamo_id=p.id
    WHERE c.nombre_completo LIKE '%Luis Elena%' AND cc.estado IN ('Programada','Parcial')
    ORDER BY cc.fecha_programada LIMIT 8`);
  console.log('Luis Elena:', JSON.stringify(luis, null, 2));

  const [all19] = await conn.query(`
    SELECT c.nombre_completo, DATE_FORMAT(cc.fecha_programada,'%Y-%m-%d') fecha,
      cc.estado, p.dias_de_cobro, cc.updated_at, cc.id cuota_id, p.id prestamo_id
    FROM Cuotas_Calendario cc JOIN Prestamos p ON p.id=cc.prestamo_id JOIN Clientes c ON c.id=p.cliente_id
    WHERE cc.fecha_programada='2026-07-19' AND cc.estado IN ('Programada','Parcial') AND p.estado='Activo'
    ORDER BY cc.updated_at DESC`);
  console.log('Cuotas 19-jul:', JSON.stringify(all19, null, 2));

  const [anticiposBatch] = await conn.query(`
    SELECT c.nombre_completo, DATE_FORMAT(cc.fecha_programada,'%Y-%m-%d') fecha,
      cc.updated_at, p.dias_de_cobro
    FROM Cuotas_Calendario cc
    JOIN Prestamos p ON p.id=cc.prestamo_id
    JOIN Clientes c ON c.id=p.cliente_id
    WHERE cc.updated_at BETWEEN '2026-07-20 07:30:00' AND '2026-07-20 07:50:00'
      AND cc.estado IN ('Programada','Parcial')
    ORDER BY cc.updated_at`);

  console.log('Updates 07:30-07:50:', JSON.stringify(anticiposBatch, null, 2));

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
