/**
 * Diagnóstico descuadre local vs nube Cobrador 2.
 * node src/scripts/diag-local-vs-nube-c2.js [fecha]
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const cobId = 'COB-mq879qxc';
  const fecha = process.argv[2] || new Date().toISOString().slice(0, 10);
  const { inicio, fin } = rangoDiaLocal(fecha);

  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id,
            c.nombre_completo, c.id AS cliente_id
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     INNER JOIN Clientes c ON p.cliente_id = c.id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.cobrador_id = ? OR pg.operador_id = ?)
     ORDER BY pg.prestamo_id, pg.fecha_pago`,
    [inicio, fin, cobId, cobId]
  );
  const total = pagos.reduce((s, p) => s + Number(p.monto_pagado || 0), 0);
  console.log('\nNube C2:', pagos.length, 'pagos, total', total.toFixed(2));

  const dup = await query(
    `SELECT prestamo_id, COUNT(*) AS n, SUM(monto_pagado) AS t
     FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND (cobrador_id = ? OR operador_id = ?)
     GROUP BY prestamo_id HAVING COUNT(*) > 1`,
    [inicio, fin, cobId, cobId]
  );
  console.log('Duplicados mismo prestamo en nube:', dup.length);
  for (const d of dup) console.log(' ', d.prestamo_id, d.n, 'pagos', Number(d.t).toFixed(2));

  const localExtra = 29377.31 - total;
  console.log('\nDiferencia reportada local-nube:', localExtra.toFixed(2));
  console.log('(Si local=29377.31 y nube=26075.98)');

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
