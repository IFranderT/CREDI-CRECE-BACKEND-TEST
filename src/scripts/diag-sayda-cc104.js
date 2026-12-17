require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const cli = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.telefono, c.direccion,
            u.nombre_completo AS cobrador
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = 'CC-104' AND c.deleted_at IS NULL`
  );
  console.log('=== CLIENTE ===');
  console.log(cli[0]);

  const prestamos = await query(
    `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
            p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
            p.fecha_desembolso, p.numero_recibo_fisico, p.renovacion_previa_id,
            p.dias_de_cobro,
            (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
             WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
     FROM Prestamos p
     WHERE p.cliente_id = 'CC-104' AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso DESC`
  );
  console.log('\n=== PRESTAMOS ===');
  for (const p of prestamos) {
    const pct =
      Number(p.monto_desembolsado) > 0
        ? Number(((Number(p.monto_total_pagar) / Number(p.monto_desembolsado) - 1) * 100).toFixed(2))
        : null;
    console.log({
      ...p,
      pct_global: pct,
      dias: p.dias_de_cobro,
    });
  }

  const activo = prestamos.find((p) => p.estado === 'Activo') || prestamos[0];
  if (!activo) {
    console.log('Sin préstamo');
    await pool.end?.();
    return;
  }

  const pagos = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id,
            u.nombre_completo AS cobrador, pg.registrado_por_admin, pg.operador_id,
            uo.nombre_completo AS operador
     FROM Pagos pg
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pg.prestamo_id = ? AND pg.deleted_at IS NULL
     ORDER BY pg.fecha_pago ASC, pg.id ASC`,
    [activo.id]
  );

  console.log('\n=== PAGOS (préstamo activo', activo.id, ') ===');
  let acum = 0;
  const total = Number(activo.monto_total_pagar);
  for (const pg of pagos) {
    acum += Number(pg.monto_pagado);
    const saldoTeorico = Math.max(0, Number((total - acum).toFixed(2)));
    console.log(
      [
        String(pg.fecha_pago).slice(0, 19),
        `pago=${Number(pg.monto_pagado).toFixed(2)}`,
        `acum=${acum.toFixed(2)}`,
        `saldo_si_cadena=${saldoTeorico.toFixed(2)}`,
        `cob=${pg.cobrador || pg.cobrador_id}`,
        pg.registrado_por_admin ? `admin/op=${pg.operador || ''}` : '',
      ]
        .filter(Boolean)
        .join(' | ')
    );
  }

  console.log('\n=== RESUMEN DESCUADRE 12-AGO ===');
  console.log({
    saldo_nube_hoy: Number(activo.saldo_pendiente),
    monto_total: total,
    monto_desembolsado: Number(activo.monto_desembolsado),
    suma_pagos: Number(acum.toFixed(2)),
    saldo_por_cadena: Math.max(0, Number((total - acum).toFixed(2))),
    form_12ago_pago: 700,
    form_12ago_saldo: 8050,
    diff_form_vs_nube: Number((8050 - Number(activo.saldo_pendiente)).toFixed(2)),
    implicado_saldo_antes_form: 8050 + 700,
    implicado_saldo_antes_nube: Number(activo.saldo_pendiente) + 700,
  });

  await pool.end?.();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
