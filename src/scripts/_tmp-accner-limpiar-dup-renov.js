/**
 * Soft-delete del 2.º cobro duplicado de renovación (mismo préstamo+monto, 1–2 s después).
 * Deja el primero. Así cumplimiento = caja Accner (C$ 41,280).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ACNER = 'COB-mq879bqw';
// Segundos ids de cada par (el duplicado)
const DUP_IDS = [
  '23f9cd26', // BELKIS 5000 — prefix; resolver full below
  '01dd09f6', // MARIO 5100
  '8a825abb', // MERY 2700
];

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const conn = await pool.getConnection();
  try {
    const fullIds = [];
    for (const pref of DUP_IDS) {
      const [rows] = await conn.execute(
        `SELECT id, monto_pagado, tipo_cobro, fecha_pago FROM Pagos
         WHERE id LIKE ? AND deleted_at IS NULL LIMIT 2`,
        [`${pref}%`]
      );
      if (!rows.length) {
        console.warn('no encontrado', pref);
        continue;
      }
      fullIds.push(rows[0].id);
      console.log('borrar', rows[0]);
    }

    await conn.beginTransaction();
    for (const id of fullIds) {
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1 WHERE id = ?`,
        [id]
      );
    }
    await conn.commit();

    await bumpCarteraVersion(null, ACNER);

    const { rangoDiaLocal } = require('../utils/fechasSql');
    const { inicio, fin } = rangoDiaLocal('2026-10-19');
    const [[tot]] = await conn.execute(
      `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) tot FROM Pagos
       WHERE deleted_at IS NULL AND cobrador_id = ? AND fecha_pago >= ? AND fecha_pago < ?`,
      [ACNER, inicio, fin]
    );
    console.log('Accner hoy tras limpieza', tot);
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    console.error(e);
    process.exitCode = 1;
  } finally {
    conn.release();
    await pool.end();
  }
})();
