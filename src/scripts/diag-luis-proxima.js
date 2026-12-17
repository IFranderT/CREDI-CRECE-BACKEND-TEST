require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');
const PID = '8d26c327-5140-49c9-a2d8-e02675fc6a21';

(async () => {
  const c = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [r] = await c.query(
    `SELECT cc.id, DATE_FORMAT(cc.fecha_programada,'%Y-%m-%d') f, cc.estado
     FROM Cuotas_Calendario cc
     INNER JOIN (
       SELECT prestamo_id, MIN(fecha_programada) fmin
       FROM Cuotas_Calendario
       WHERE prestamo_id=? AND estado IN ('Programada','Parcial') AND deleted_at IS NULL
       GROUP BY prestamo_id
     ) t ON t.prestamo_id=cc.prestamo_id AND t.fmin=cc.fecha_programada
     WHERE cc.prestamo_id=? AND cc.estado IN ('Programada','Parcial')`,
    [PID, PID]
  );
  console.log('proxima_cuota (MIN):', r);
  await c.end();
})();
