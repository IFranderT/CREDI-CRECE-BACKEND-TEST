/**
 * Mete a la ruta de Vielka los activos asignados a ella pero sin Ruta_Clientes.
 *   node src/scripts/agregar-nuevos-ruta-vielka.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const RUTA = 'RUTA-COB-mq879bqw';
const COB = 'COB-mq879bqw';
const CODES = ['CC-272', 'CC-273', 'CC-274', 'CC-275', 'CC-276', 'CC-277'];

function diasJson(raw) {
  if (raw == null) return JSON.stringify(['LUNES']);
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) && p.length ? JSON.stringify(p) : JSON.stringify(['LUNES']);
    } catch {
      return JSON.stringify(['LUNES']);
    }
  }
  if (Array.isArray(raw) && raw.length) return JSON.stringify(raw);
  return JSON.stringify(['LUNES']);
}

async function main() {
  const maxR = await query(
    `SELECT COALESCE(MAX(orden_visita), 0) AS m FROM Ruta_Clientes WHERE ruta_id = ?`,
    [RUTA]
  );
  let orden = Number(maxR[0].m) || 0;

  const prestamos = await query(
    `SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, p.dias_de_cobro
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.id IN (?, ?, ?, ?, ?, ?) AND c.deleted_at IS NULL`,
    CODES
  );
  const byCode = new Map(prestamos.map((r) => [r.codigo, r]));

  const conn = await getConnection();
  const inserted = [];
  try {
    await conn.beginTransaction();
    for (const code of CODES) {
      const row = byCode.get(code);
      if (!row) {
        inserted.push({ codigo: code, status: 'no_activo' });
        continue;
      }
      if (row.cobrador_id !== COB) {
        await conn.execute(
          `UPDATE Clientes SET cobrador_id = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
          [COB, code]
        );
      }
      const [ya] = await conn.execute(
        `SELECT ruta_id FROM Ruta_Clientes WHERE ruta_id = ? AND cliente_id = ?`,
        [RUTA, code]
      );
      if (ya.length) {
        inserted.push({ codigo: code, nombre: row.nombre_completo, status: 'ya_en_ruta' });
        continue;
      }
      orden += 1;
      await conn.execute(
        `INSERT INTO Ruta_Clientes (ruta_id, cliente_id, orden_visita, dias_cobro) VALUES (?, ?, ?, ?)`,
        [RUTA, code, orden, diasJson(row.dias_de_cobro)]
      );
      inserted.push({
        codigo: code,
        nombre: row.nombre_completo,
        orden,
        status: 'ok',
      });
    }
    await bumpCarteraVersion(conn);
    await conn.commit();
    console.log(JSON.stringify({ ok: true, ruta: RUTA, inserted }, null, 2));
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
