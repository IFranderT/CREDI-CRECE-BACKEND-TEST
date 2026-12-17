/**
 * Registra pagos del 27 cuando el saldo en nube YA es el del form (después del pago).
 * Misma lógica que Migdalia: insertar Pagos + cuotas, NO restar saldo otra vez.
 *
 * CC-19 Raúl: 200 → 4700
 * CC-231 Lilliana: 1580 → 12660
 * CC-134 Lisbania: 4000 → 47000
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const FECHA = '2026-07-27';
const CASOS = [
  { codigo: 'CC-19', pago: 200, saldo_final: 4700, nombre: 'Raul' },
  { codigo: 'CC-231', pago: 1580, saldo_final: 12660, nombre: 'Lilliana' },
  { codigo: 'CC-134', pago: 4000, saldo_final: 47000, nombre: 'Lisbania' },
];

(async () => {
  const resultados = [];
  const conn = await getConnection();
  try {
    for (const c of CASOS) {
      const rows = await query(
        `SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, p.id AS prestamo_id, p.saldo_pendiente, p.estado
         FROM Clientes c
         JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
         WHERE c.id = ? AND c.deleted_at IS NULL
         LIMIT 1`,
        [c.codigo]
      );
      if (!rows.length) {
        resultados.push({ ...c, ok: false, error: 'sin_activo' });
        continue;
      }
      const p = rows[0];
      const saldoAntes = Number(p.saldo_pendiente);

      const [dup] = await conn.execute(
        `SELECT id, monto_pagado FROM Pagos
         WHERE prestamo_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = ?
         LIMIT 1`,
        [p.prestamo_id, FECHA]
      );
      if (dup.length) {
        resultados.push({
          codigo: c.codigo,
          nombre: p.nombre_completo,
          ok: true,
          ya_existia: true,
          saldo: saldoAntes,
          pago_nube: Number(dup[0].monto_pagado),
        });
        continue;
      }

      try {
        await conn.beginTransaction();
        await conn.execute(
          `INSERT INTO Pagos
             (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
              is_synced, registrado_por_admin, operador_id)
           VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
          [uuidv4(), p.prestamo_id, p.cobrador_id || null, c.pago, FECHA, p.cobrador_id || null]
        );
        await aplicarMontoACuotas(conn, p.prestamo_id, c.pago, FECHA);
        await conn.execute(
          `UPDATE Prestamos SET saldo_pendiente = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
          [c.saldo_final, p.prestamo_id]
        );
        await conn.commit();
        resultados.push({
          codigo: c.codigo,
          nombre: p.nombre_completo,
          ok: true,
          saldo_antes: saldoAntes,
          pago_registrado: c.pago,
          saldo_despues: c.saldo_final,
        });
      } catch (e) {
        await conn.rollback();
        resultados.push({ codigo: c.codigo, nombre: p.nombre_completo, ok: false, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion();
  console.log(JSON.stringify({ resultados, version }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
