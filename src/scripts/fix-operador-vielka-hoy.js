require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const [v] = await query(`SELECT id FROM Usuarios WHERE email = 'cobrador1' LIMIT 1`);
  const { inicio, fin } = rangoDiaLocal(hoyISO());
  const conn = await getConnection();
  const [r] = await conn.execute(
    `UPDATE Pagos SET operador_id = ?
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ? AND cobrador_id = ?`,
    [v.id, inicio, fin, v.id]
  );
  await conn.commit();
  conn.release();
  console.log('operador_id actualizado:', r.affectedRows);
  await pool.end();
})();
