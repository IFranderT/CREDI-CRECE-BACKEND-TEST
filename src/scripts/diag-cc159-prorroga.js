require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const cols = await query(`SHOW COLUMNS FROM Prestamos`);
  const relevant = cols
    .map((c) => c.Field)
    .filter((f) => /plazo|prorro|seman|base/i.test(f));
  console.log('cols', relevant);

  const p = (
    await query(
      `SELECT * FROM Prestamos WHERE id='b14f9ed9-84cc-4aa0-ab3b-535bf44b9531'`
    )
  )[0];
  const out = {};
  for (const f of relevant) out[f] = p[f];
  console.log('activo', out);
  console.log('plazo_semanas', p.plazo_semanas);

  const log = (
    await query(
      `SELECT plazo_semanas, nuevo_desembolso, saldo_pendiente_anterior
       FROM Renovaciones_Log WHERE prestamo_nuevo_id=?`,
      [p.id]
    )
  )[0];
  console.log('log', log);

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
