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

  const cuotaId = 'e59c7299-01d3-4744-8390-ba89199b51ee';
  const [cuota] = await conn.query(
    `SELECT cc.*, c.nombre_completo, p.dias_de_cobro, p.periodicidad
     FROM Cuotas_Calendario cc
     JOIN Prestamos p ON p.id = cc.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE cc.id = ?`,
    [cuotaId]
  );
  console.log('Cuota Luis:', JSON.stringify(cuota[0], null, 2));

  const prestamoId = cuota[0].prestamo_id;
  const [vecinas] = await conn.query(
    `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') fecha, estado, monto_programado, monto_pagado, updated_at
     FROM Cuotas_Calendario
     WHERE prestamo_id = ? AND deleted_at IS NULL
       AND fecha_programada BETWEEN '2026-07-10' AND '2026-07-25'
     ORDER BY fecha_programada`,
    [prestamoId]
  );
  console.log('Cuotas vecinas:', JSON.stringify(vecinas, null, 2));

  const { listarCuotasPendientesSinHistorial } = require('../utils/feriados');
  // Need db query module - use direct require
  process.env.DB_NAME = process.env.DB_NAME;
  const sinHist = await listarCuotasPendientesSinHistorial({ limit: 100 });
  const luis = sinHist.filter((x) => x.nombre_completo.includes('Luis Elena'));
  console.log('En sin-historial API logic:', luis.length, luis);

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
