/**
 * Valida calidad de cartera en nube tras carga.
 * node src/scripts/auditar-cartera-post-carga.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const out = {};

  out.resumen = (
    await query(`
    SELECT
      (SELECT COUNT(*) FROM Clientes WHERE deleted_at IS NULL) AS clientes,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL) AS prestamos,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado='Activo') AS activos,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado='Pagado') AS pagados,
      (SELECT COUNT(*) FROM Pagos WHERE deleted_at IS NULL) AS pagos,
      (SELECT COUNT(*) FROM Cuotas_Calendario WHERE deleted_at IS NULL) AS cuotas,
      (SELECT COUNT(*) FROM Historial_Prorrogas WHERE deleted_at IS NULL) AS prorrogas,
      (SELECT COUNT(*) FROM Ruta_Clientes) AS ruta_clientes,
      (SELECT ROUND(SUM(saldo_pendiente),2) FROM Prestamos WHERE deleted_at IS NULL AND estado='Activo') AS sum_saldo,
      (SELECT ROUND(SUM(monto_total_pagar),2) FROM Prestamos WHERE deleted_at IS NULL) AS sum_total,
      (SELECT ROUND(SUM(monto_desembolsado),2) FROM Prestamos WHERE deleted_at IS NULL) AS sum_desembolso
  `)
  )[0];

  // integridad: saldo ≈ total - sum(pagos)
  const descuadres = await query(`
    SELECT p.id, c.nombre_completo, c.cedula,
      p.monto_desembolsado, p.plazo_semanas, p.monto_total_pagar, p.saldo_pendiente,
      COALESCE(pay.t, 0) AS sum_pagos,
      ROUND(p.monto_total_pagar - COALESCE(pay.t, 0), 2) AS saldo_esperado,
      ROUND(ABS(p.saldo_pendiente - (p.monto_total_pagar - COALESCE(pay.t, 0))), 2) AS diff
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    LEFT JOIN (
      SELECT prestamo_id, SUM(monto_pagado) AS t
      FROM Pagos WHERE deleted_at IS NULL
      GROUP BY prestamo_id
    ) pay ON pay.prestamo_id = p.id
    WHERE p.deleted_at IS NULL
      AND ABS(p.saldo_pendiente - (p.monto_total_pagar - COALESCE(pay.t, 0))) > 1.5
    ORDER BY diff DESC
    LIMIT 20
  `);
  out.descuadres_saldo_vs_pagos = {
    n: descuadres.length,
    sample: descuadres.slice(0, 10),
  };

  // saldo > total (mal)
  const saldosAltos = await query(`
    SELECT c.nombre_completo, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
      ROUND(p.saldo_pendiente - p.monto_total_pagar, 2) AS exceso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL AND p.saldo_pendiente > p.monto_total_pagar + 0.02
    LIMIT 15
  `);
  out.saldo_mayor_total = { n: saldosAltos.length, sample: saldosAltos };

  // Luis
  out.luis = await query(`
    SELECT c.nombre_completo, c.cedula, p.monto_desembolsado, p.plazo_semanas,
      p.tasa_interes_aplicada, p.monto_total_pagar, p.saldo_pendiente, p.cuota_semanal_base,
      p.estado, p.fecha_desembolso,
      (SELECT COUNT(*) FROM Historial_Prorrogas h WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS n_pr,
      (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos g WHERE g.prestamo_id=p.id AND g.deleted_at IS NULL) AS sum_pagos
    FROM Clientes c
    JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
    WHERE c.nombre_completo LIKE '%LUIS ENRIQUE GONZALEZ%'
       OR c.cedula LIKE '1610302930006V%'
    LIMIT 5
  `);

  // Yessica sample
  out.yessica = await query(`
    SELECT c.nombre_completo, p.monto_desembolsado, p.plazo_semanas, p.monto_total_pagar,
      p.saldo_pendiente, p.tasa_interes_aplicada,
      (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos g WHERE g.prestamo_id=p.id AND g.deleted_at IS NULL) AS sum_pagos,
      (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS sem_pr
    FROM Clientes c
    JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
    WHERE c.nombre_completo LIKE '%YESSICA CAROLINA GONZALEZ%'
    LIMIT 3
  `);

  // prórrogas resumen
  out.prorrogas = (
    await query(`
    SELECT COUNT(*) AS prestamos_con_pr,
      COALESCE(SUM(sem_extra),0) AS total_semanas_extra
    FROM (
      SELECT prestamo_id, SUM(semanas_extra) AS sem_extra
      FROM Historial_Prorrogas
      WHERE deleted_at IS NULL
      GROUP BY prestamo_id
    ) t
  `)
  )[0];

  // nombres vacíos
  out.nombres_incompletos = await query(`
    SELECT COUNT(*) AS n FROM Clientes
    WHERE deleted_at IS NULL
      AND (primer_nombre IS NULL OR primer_nombre = ''
        OR primer_apellido IS NULL OR primer_apellido = '')
  `);

  // por cobrador
  out.por_cobrador = await query(`
    SELECT u.email, u.nombre_completo,
      COUNT(DISTINCT c.id) AS clientes,
      COUNT(DISTINCT p.id) AS prestamos,
      ROUND(SUM(p.saldo_pendiente),2) AS saldo
    FROM Clientes c
    JOIN Usuarios u ON u.id = c.cobrador_id
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado='Activo'
    WHERE c.deleted_at IS NULL
    GROUP BY u.id, u.email, u.nombre_completo
  `);

  // cédulas duplicadas malas
  out.cedulas_dup = await query(`
    SELECT cedula, COUNT(*) n FROM Clientes
    WHERE deleted_at IS NULL AND cedula IS NOT NULL AND cedula != ''
    GROUP BY cedula HAVING COUNT(*) > 1
    LIMIT 10
  `);

  // prestamos sin ruta
  out.sin_ruta = (
    await query(`
    SELECT COUNT(*) AS n FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL AND p.estado='Activo'
      AND NOT EXISTS (SELECT 1 FROM Ruta_Clientes rc WHERE rc.cliente_id = c.id)
  `)
  )[0];

  const bad =
    out.descuadres_saldo_vs_pagos.n +
    out.saldo_mayor_total.n +
    Number(out.sin_ruta?.n || 0);

  out.veredicto = {
    ok: bad === 0 && Number(out.resumen.cuotas || 0) === 0,
    cuotas_calendario_ok: Number(out.resumen.cuotas || 0) === 0,
    descuadres: out.descuadres_saldo_vs_pagos.n,
    saldo_gt_total: out.saldo_mayor_total.n,
    sin_ruta: Number(out.sin_ruta?.n || 0),
    mensaje:
      bad === 0
        ? 'Cartera coherente: saldos vs pagos, sin cuotas calendario, todos en ruta.'
        : 'Hay hallazgos; ver descuadres / saldo_mayor_total / sin_ruta.',
  };

  console.log(JSON.stringify(out, null, 2));
  await pool.end();
  if (!out.veredicto.ok) process.exitCode = 2;
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});
