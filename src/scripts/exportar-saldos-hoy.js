/**
 * Excel saldos al día (activos): codigo, nombre, cedula, saldo.
 *   node src/scripts/exportar-saldos-hoy.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const hoy = hoyISO();
  const rows = await query(
    `SELECT c.id AS codigo,
            c.nombre_completo,
            c.cedula,
            p.saldo_pendiente AS saldo
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.deleted_at IS NULL
       AND c.deleted_at IS NULL
       AND p.estado = 'Activo'
     ORDER BY c.id`
  );

  const data = rows.map((r) => ({
    codigo: r.codigo,
    nombre_completo: r.nombre_completo,
    cedula: r.cedula || '',
    saldo: Number(Number(r.saldo || 0).toFixed(2)),
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(data);
  ws['!cols'] = [{ wch: 10 }, { wch: 40 }, { wch: 20 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Saldos');

  const out = path.join(
    __dirname,
    '../../../',
    `Saldos_clientes_${hoy}.xlsx`
  );
  XLSX.writeFile(wb, out);

  const total = data.reduce((s, r) => s + r.saldo, 0);
  console.log(
    JSON.stringify(
      {
        ok: true,
        fecha_corte: hoy,
        clientes: data.length,
        cartera: Number(total.toFixed(2)),
        archivo: out,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
