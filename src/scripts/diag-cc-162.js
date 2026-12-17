require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');

(async () => {
  const c162 = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.cobrador_id, u.email
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id WHERE c.id = 'CC-162'`
  );
  const stats = await query(
    `SELECT COUNT(*) n, MIN(id) mn, MAX(id) mx FROM Clientes WHERE id LIKE 'CC-%'`
  );
  const vielka = await query(
    `SELECT COUNT(*) clientes FROM Clientes WHERE cobrador_id = (
      SELECT id FROM Usuarios WHERE email = 'cobrador1' LIMIT 1
    )`
  );
  const pagosHoy = await query(
    `SELECT COUNT(*) n FROM Pagos pg
     JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE u.email = 'cobrador1' AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= '2026-07-01 06:00:00' AND pg.fecha_pago < '2026-07-02 06:00:00'`
  );
  console.log('CC-162:', c162[0] || 'NO EXISTE');
  console.log('Clientes CC-*:', stats[0]);
  console.log('Clientes Vielka:', vielka[0]);
  console.log('Pagos Vielka hoy NI:', pagosHoy[0]);
  await pool.end();
})();
