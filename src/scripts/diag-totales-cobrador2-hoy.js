/**
 * Compara totales Cobrador 2: nube (abonos admin) vs criterios locales.
 * Uso: node src/scripts/diag-totales-cobrador2-hoy.js [fecha YYYY-MM-DD]
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const cobId = 'COB-mq879qxc';
  const fecha = process.argv[2] || new Date().toISOString().slice(0, 10);
  const { inicio, fin } = rangoDiaLocal(fecha);

  const [cob] = await query('SELECT id, nombre_completo FROM Usuarios WHERE id = ?', [cobId]);
  console.log('\n===', cob?.nombre_completo || cobId, '| fecha', fecha, '===');
  console.log('Rango Nicaragua:', inicio, '->', fin);

  const totAdmin = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS t FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
    [inicio, fin]
  );
  console.log('\nAbonos del dia (TODOS cobradores, nube):', Number(totAdmin[0].t).toFixed(2), `(${totAdmin[0].n} pagos)`);

  const totC2 = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS t FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND (cobrador_id = ? OR operador_id = ?)`,
    [inicio, fin, cobId, cobId]
  );
  console.log('Nube Cobrador 2 (cobrador_id OR operador_id):', Number(totC2[0].t).toFixed(2), `(${totC2[0].n})`);

  const soloCob = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS t FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ? AND cobrador_id = ?`,
    [inicio, fin, cobId]
  );
  console.log('Nube solo cobrador_id = C2:', Number(soloCob[0].t).toFixed(2), `(${soloCob[0].n})`);

  const otroCobOpC2 = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS t FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND operador_id = ? AND cobrador_id <> ?`,
    [inicio, fin, cobId, cobId]
  );
  console.log('Nube operador=C2 pero cobrador_id distinto:', Number(otroCobOpC2[0].t).toFixed(2), `(${otroCobOpC2[0].n})`);

  const dup = await query(
    `SELECT prestamo_id, COUNT(*) AS n, SUM(monto_pagado) AS t FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND (cobrador_id = ? OR operador_id = ?)
     GROUP BY prestamo_id HAVING COUNT(*) > 1`,
    [inicio, fin, cobId, cobId]
  );
  if (dup.length) {
    console.log('\nDuplicados mismo prestamo hoy (C2):', dup.length);
    for (const d of dup) console.log(' ', d.prestamo_id, d.n, 'pagos', Number(d.t).toFixed(2));
  }

  const porCobrador = await query(
    `SELECT COALESCE(u.nombre_completo, uo.nombre_completo, 'Sin nombre') AS nombre,
            pg.cobrador_id, pg.operador_id,
            COUNT(*) AS n, SUM(pg.monto_pagado) AS t
     FROM Pagos pg
     LEFT JOIN Usuarios u ON pg.cobrador_id = u.id
     LEFT JOIN Usuarios uo ON pg.operador_id = uo.id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY pg.cobrador_id, pg.operador_id
     ORDER BY t DESC`,
    [inicio, fin]
  );
  console.log('\nDesglose nube por cobrador_id / operador_id:');
  for (const r of porCobrador) {
    console.log(
      `  ${r.nombre}: cob=${r.cobrador_id} op=${r.operador_id} -> ${Number(r.t).toFixed(2)} (${r.n} pagos)`
    );
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
