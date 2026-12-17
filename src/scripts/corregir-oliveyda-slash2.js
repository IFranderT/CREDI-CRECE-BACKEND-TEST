/**
 * Oliveyda: /2 debe ser CC-150, no CC-21.
 * Solo nombre + cédula. No toca préstamos ni pagos.
 *
 *   CONFIRM_OLIVEYDA_SLASH2=yes node src/scripts/corregir-oliveyda-slash2.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

(async () => {
  const antes = await query(
    `SELECT id, nombre_completo, cedula, cobrador_id
     FROM Clientes WHERE id IN ('CC-21', 'CC-150') AND deleted_at IS NULL`
  );
  console.log('antes', antes);

  if (process.env.CONFIRM_OLIVEYDA_SLASH2 !== 'yes') {
    console.log('Dry-run. Ejecute con CONFIRM_OLIVEYDA_SLASH2=yes');
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // Evitar choque de cédula única al intercambiar
    await conn.execute(
      `UPDATE Clientes SET cedula = '4410111890002M/tmp', updated_at = NOW(), is_synced = 1
       WHERE id = 'CC-21'`
    );

    // CC-150: poner /2
    await conn.execute(
      `UPDATE Clientes SET
         nombre_completo = 'OLIVEYDA SOLORZANO /2',
         cedula = '4410111890002M/2',
         updated_at = NOW(),
         is_synced = 1
       WHERE id = 'CC-150'`
    );

    // CC-21: quitar /2
    await conn.execute(
      `UPDATE Clientes SET
         nombre_completo = 'OLIVEYDA SOLORZANO',
         cedula = '4410111890002M',
         updated_at = NOW(),
         is_synced = 1
       WHERE id = 'CC-21'`
    );

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const cobIds = [...new Set(antes.map((r) => r.cobrador_id).filter(Boolean))];
  const version = await bumpCarteraVersion(null, cobIds.length ? cobIds : null);
  const despues = await query(
    `SELECT id, nombre_completo, cedula FROM Clientes WHERE id IN ('CC-21', 'CC-150')`
  );
  console.log(JSON.stringify({ ok: true, despues, version }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
