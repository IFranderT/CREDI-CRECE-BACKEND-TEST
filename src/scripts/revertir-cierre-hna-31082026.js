/**
 * Revierte cierre erróneo de 8 préstamos (filas HNA/HNO emparejadas por cédula).
 * Restaura saldo según contabilidad al 31-8-26.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { getConnection, pool } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const FILE = path.join(__dirname, '../../../Saldos al 31-8-26 contabilidad.xlsx');
const RESTORE = [
  { no: 7 },
  { no: 9 },
  { no: 55 },
  { no: 74 },
  { no: 97 },
  { no: 120 },
  { no: 159 },
  { no: 219 },
];

function parseSaldos() {
  const rows = XLSX.utils.sheet_to_json(XLSX.readFile(FILE, { raw: true }).Sheets['Hoja1'], {
    header: 1,
    defval: null,
  });
  const map = new Map();
  for (const r of rows) {
    const no = Number(r[0]);
    if (Number.isFinite(no) && no >= 1) map.set(no, Number(Number(r[3] || 0).toFixed(2)));
  }
  return map;
}

(async () => {
  const saldos = parseSaldos();
  const conn = await getConnection();
  const out = [];

  try {
    for (const { no } of RESTORE) {
      const codigo = `CC-${no}`;
      const saldo = saldos.get(no);
      if (saldo == null) throw new Error(`Sin saldo contabilidad para ${codigo}`);

      const [rows] = await conn.execute(
        `SELECT p.id, p.saldo_pendiente, p.estado, c.cobrador_id
         FROM Prestamos p
         JOIN Clientes c ON c.id = p.cliente_id
         WHERE c.id = ? AND p.deleted_at IS NULL
         ORDER BY p.updated_at DESC
         LIMIT 1`,
        [codigo]
      );
      if (!rows.length) {
        out.push({ codigo, ok: false, error: 'sin prestamo' });
        continue;
      }
      const p = rows[0];

      await conn.beginTransaction();
      await conn.execute(
        `UPDATE Prestamos SET saldo_pendiente = ?, estado = 'Activo', is_synced = 1, updated_at = NOW() WHERE id = ?`,
        [saldo, p.id]
      );

      await conn.execute(
        `DELETE FROM Pagos
         WHERE prestamo_id = ? AND registrado_por_admin = 1 AND deleted_at IS NULL`,
        [p.id]
      );

      await conn.execute(
        `UPDATE Pagos SET deleted_at = NULL, is_synced = 1, updated_at = NOW()
         WHERE prestamo_id = ? AND registrado_por_admin = 1 AND deleted_at IS NOT NULL`,
        [p.id]
      );

      await conn.commit();
      out.push({
        codigo,
        prestamo_id: p.id,
        saldo_antes: Number(p.saldo_pendiente),
        saldo_restaurado: saldo,
        ok: true,
      });
    }
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }

  await bumpCarteraVersion(null, []);
  console.log(JSON.stringify(out, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
