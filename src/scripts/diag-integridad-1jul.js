require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const dia = '2026-07-01';
  const { inicio, fin } = rangoDiaLocal(dia);

  const pagos1jul = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.registrado_por_admin,
            u.email AS cobrador, c.id AS cliente_id, c.nombre_completo, c.cedula,
            p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );

  console.log(`\n=== PAGOS 1 JULIO (${inicio} → ${fin}) ===`);
  console.log('Total:', pagos1jul.length, '| Suma:', pagos1jul.reduce((s, p) => s + Number(p.monto_pagado), 0).toFixed(2));
  for (const p of pagos1jul) {
    console.log(
      `  ${p.nombre_completo} | C$${p.monto_pagado} | saldo=${p.saldo_pendiente} | ${p.cobrador || 'admin'}`
    );
  }

  const audit = await runAuditoriaIntegridad();
  console.log('\n=== AUDITORÍA ===');
  console.log('problemas_total:', audit.problemas_total);
  console.log('calificacion:', audit.calificacion);
  console.log('saldos criticos:', audit.saldos_activos.criticos.length);
  for (const c of audit.saldos_activos.criticos) {
    console.log(' CRITICO:', c.nombre, c.issues);
  }
  console.log('pagos vs cuotas:', audit.pagos_vs_cuotas.length);
  for (const p of audit.pagos_vs_cuotas) {
    console.log(' PvC:', p.nombre_completo, 'diff', p.diff, 'pagos', p.sum_pagos, 'cuotas', p.sum_cuotas);
  }
  console.log('dup mismo dia:', audit.pagos_duplicados_dia.length);
  for (const d of audit.pagos_duplicados_dia) {
    console.log(' DUP:', d.nombre_completo, d.dia, d.n_pagos, d.monto_total, d.pago_ids);
  }
  console.log('estados:', audit.estados_inconsistentes.length);

  if (pagos1jul.length) {
    const ids = [...new Set(pagos1jul.map((p) => p.prestamo_id))];
    const ph = ids.map(() => '?').join(',');
    const detalle = await query(
      `SELECT p.id, c.nombre_completo, p.saldo_pendiente, p.monto_total_pagar,
              (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos WHERE prestamo_id=p.id AND deleted_at IS NULL) sum_pagos,
              (SELECT COALESCE(SUM(monto_pagado),0) FROM Cuotas_Calendario WHERE prestamo_id=p.id AND deleted_at IS NULL) sum_cuotas
       FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
       WHERE p.id IN (${ph})`,
      ids
    );
    console.log('\n=== DETALLE PRÉSTAMOS COBRADOS 1 JUL ===');
    for (const r of detalle) {
      const esperado = Math.max(0, Number(r.monto_total_pagar) - Number(r.sum_pagos));
      const diffSaldo = Number(r.saldo_pendiente) - esperado;
      const diffPC = Number(r.sum_pagos) - Number(r.sum_cuotas);
      if (Math.abs(diffSaldo) > 1.5 || Math.abs(diffPC) > 1.5) {
        console.log(' ⚠', r.nombre_completo);
        console.log('    saldo', r.saldo_pendiente, 'esperado', esperado.toFixed(2), 'diff', diffSaldo.toFixed(2));
        console.log('    pagos', r.sum_pagos, 'cuotas', r.sum_cuotas, 'diff P-C', diffPC.toFixed(2));
      }
    }
  }

  await pool.end();
})();
