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
  const [p] = await conn.query(
    'SELECT plazo_semanas, monto_total_pagar, saldo_pendiente, fecha_desembolso FROM Prestamos WHERE id=?',
    [pid]
  );
  console.log('Prestamo:', p[0]);
  const [cnt] = await conn.query(
    `SELECT estado, COUNT(*) n FROM Cuotas_Calendario WHERE prestamo_id=? AND deleted_at IS NULL GROUP BY estado`,
    [pid]
  );
  console.log('Estados:', cnt);
  const [first] = await conn.query(
    `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') f, estado FROM Cuotas_Calendario
     WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_programada LIMIT 3`,
    [pid]
  );
  const [last] = await conn.query(
    `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') f, estado FROM Cuotas_Calendario
     WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_programada DESC LIMIT 5`,
    [pid]
  );
  console.log('First:', first);
  console.log('Last:', last);
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
