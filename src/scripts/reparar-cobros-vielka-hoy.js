/**
 * Reasigna cobros del día a Vielka (confirmado: todos fueron de ella).
 * Uso: node src/scripts/reparar-cobros-vielka-hoy.js [--dry-run] [--fecha=YYYY-MM-DD]
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');

const dryRun = process.argv.includes('--dry-run');
const fechaArg = process.argv.find((a) => a.startsWith('--fecha='));
const fecha = fechaArg ? fechaArg.split('=')[1] : hoyISO();

(async () => {
  const [vielka] = await query(`SELECT id, nombre_completo FROM Usuarios WHERE email = 'cobrador1' LIMIT 1`);
  if (!vielka?.id) throw new Error('No se encontró Vielka (cobrador1)');

  const { inicio, fin } = rangoDiaLocal(fecha);
  const candidatos = await query(
    `SELECT pg.id, pg.monto_pagado, pg.cobrador_id, pg.operador_id,
            c.nombre_completo AS cliente, c.cobrador_id AS cliente_cobrador_id,
            u.nombre_completo AS cobrador_actual
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND COALESCE(pg.registrado_por_admin, 0) = 0
       AND pg.cobrador_id != ?`,
    [inicio, fin, vielka.id]
  );

  console.log(`Fecha ${fecha} | candidatos a reparar: ${candidatos.length}${dryRun ? ' (dry-run)' : ''}`);
  for (const p of candidatos) {
    console.log(`  ${p.id} | ${p.cliente} | C$${p.monto_pagado} | era: ${p.cobrador_actual}`);
  }

  if (!candidatos.length || dryRun) {
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    for (const p of candidatos) {
      await conn.execute(
        `UPDATE Pagos SET cobrador_id = ?, operador_id = ?, updated_at = NOW()
         WHERE id = ?`,
        [vielka.id, vielka.id, p.id]
      );
    }
    await conn.commit();
    console.log(`Reparados ${candidatos.length} pago(s) → ${vielka.nombre_completo}`);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
