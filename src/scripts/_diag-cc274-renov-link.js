require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');

(async () => {
  const rows = await query(
    `SELECT id, estado, ROUND(saldo_pendiente,2) s, renovacion_previa_id
     FROM Prestamos WHERE cliente_id='CC-274'`
  );
  console.log('prestamos', rows);

  try {
    const logs = await query(
      `SELECT id, prestamo_anterior_id, prestamo_nuevo_id,
              ROUND(saldo_pendiente_anterior,2) saldo_ant,
              ROUND(nuevo_desembolso,2) nuevo,
              DATE_FORMAT(fecha_renovacion,'%Y-%m-%d') fecha
       FROM Renovaciones_Log
       WHERE prestamo_nuevo_id IN ('d4ecc6c1-6d49-49a1-9165-f7e8c55c3f41','d5f40800-e074-49c0-aa1a-a3f07974262c')
          OR prestamo_anterior_id IN ('d4ecc6c1-6d49-49a1-9165-f7e8c55c3f41','d5f40800-e074-49c0-aa1a-a3f07974262c')`
    );
    console.log('logs', logs);
  } catch (e) {
    console.log('logs err', e.message);
  }

  // columnas reales
  const cols = await query(`SHOW COLUMNS FROM Prestamos LIKE '%renov%'`);
  console.log('renov cols', cols.map((c) => c.Field));

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
