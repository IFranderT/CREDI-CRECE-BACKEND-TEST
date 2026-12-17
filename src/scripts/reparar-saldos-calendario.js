/**
 * Alinea saldo_pendiente de cada préstamo activo con la suma del calendario pendiente.
 * Uso: node src/scripts/reparar-saldos-calendario.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');

async function main() {
  const rows = await query(`
    SELECT p.id, p.saldo_pendiente,
           (SELECT COALESCE(SUM(GREATEST(0, cc.monto_programado - cc.monto_pagado)), 0)
            FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.estado IN ('Programada','Parcial') AND cc.deleted_at IS NULL) AS saldo_cal
    FROM Prestamos p
    WHERE p.estado = 'Activo' AND p.deleted_at IS NULL
    HAVING ABS(p.saldo_pendiente - saldo_cal) > 0.02`);

  console.log(`Prestamos a corregir: ${rows.length}`);
  const conn = await getConnection();
  const version = new Date().toISOString();
  try {
    await conn.beginTransaction();
    for (const r of rows) {
      const saldo = Number(Number(r.saldo_cal).toFixed(2));
      await conn.execute(
        `UPDATE Prestamos SET saldo_pendiente = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
        [saldo, r.id]
      );
    }
    const [exVer] = await conn.execute(
      `SELECT id FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION' LIMIT 1`
    );
    if (exVer.length) {
      await conn.execute(
        `UPDATE Parametros_Globales SET valor = ?, updated_at = NOW() WHERE clave = 'CARTERA_DEMO_VERSION'`,
        [version]
      );
    } else {
      await conn.execute(
        `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
         VALUES (?, 'CARTERA_DEMO_VERSION', ?, 'Versión cartera demo para sync app', 1)`,
        [uuidv4(), version]
      );
    }
    await conn.commit();
    console.log(`✅ Saldos corregidos: ${rows.length}`);
    console.log(`   CARTERA_DEMO_VERSION = ${version}`);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

main()
  .catch((e) => {
    console.error('❌', e.message);
    process.exit(1);
  })
  .finally(() => pool.end());
