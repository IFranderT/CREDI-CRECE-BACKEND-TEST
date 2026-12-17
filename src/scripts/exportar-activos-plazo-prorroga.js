/**
 * Excel de préstamos Activos: plazo, prórroga, interés global, pagado, saldo.
 *
 *   node src/scripts/exportar-activos-plazo-prorroga.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const money = (n) => Number(Number(n || 0).toFixed(2));
const OUT = path.join(__dirname, '../../../Prestamos_activos_plazo_prorroga_interes.xlsx');

async function main() {
  const rows = await query(`
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      c.cedula,
      c.cobrador_id,
      u.nombre_completo AS cobrador,
      u.email AS cobrador_email,
      p.id AS prestamo_id,
      DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso, '+00:00', '-06:00'), '%Y-%m-%d') AS fecha_desembolso,
      p.numero_recibo_fisico AS recibo,
      ROUND(p.monto_desembolsado, 2) AS monto,
      ROUND(p.monto_total_pagar, 2) AS total_a_pagar,
      ROUND(p.saldo_pendiente, 2) AS saldo,
      p.plazo_semanas AS plazo_producto,
      ROUND(p.tasa_interes_aplicada, 4) AS tasa,
      ROUND(p.cuota_semanal_base, 2) AS cuota,
      CASE WHEN p.renovacion_previa_id IS NULL THEN 'NO' ELSE 'SI' END AS es_renovacion,
      COALESCE((
        SELECT SUM(h.semanas_extra)
        FROM Historial_Prorrogas h
        WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
      ), 0) AS prorroga_semanas,
      COALESCE((
        SELECT SUM(pg.monto_pagado)
        FROM Pagos pg
        WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL
      ), 0) AS pagado_reg
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    ORDER BY CAST(SUBSTRING(c.id, 4) AS UNSIGNED), c.id
  `);

  const simple = rows.map((r) => {
    const mon = money(r.monto);
    const tot = money(r.total_a_pagar);
    const sal = money(r.saldo);
    const prorroga = Number(r.prorroga_semanas) || 0;
    const plazoProd = Number(r.plazo_producto) || 0;
    // Tras aplicar prórroga, plazo_semanas suele ser total (base+prórroga)
    const plazoBase = prorroga > 0 && plazoProd > prorroga ? plazoProd - prorroga : plazoProd;
    const interesGlobal =
      mon > 0 ? money((tot / mon - 1) * 100) : null;
    const loPagado = money(Math.max(0, tot - sal));

    return {
      Codigo: r.codigo,
      Cliente: r.nombre_completo,
      Cedula: r.cedula || '',
      Cobrador: r.cobrador || r.cobrador_email || r.cobrador_id || '',
      Fecha_desembolso: r.fecha_desembolso,
      Recibo: r.recibo || '',
      Renovacion: r.es_renovacion,
      Monto: mon,
      Total_a_pagar: tot,
      Interes_global_pct: interesGlobal,
      Plazo_base_semanas: plazoBase,
      Prorroga_semanas: prorroga,
      Plazo_total_semanas: plazoProd,
      Cuota_semanal: r.cuota != null ? money(r.cuota) : null,
      Lo_pagado: loPagado,
      Saldo_pendiente: sal,
    };
  });

  const resumen = [
    {
      fecha_generacion: new Date().toISOString(),
      activos: simple.length,
      suma_monto: money(simple.reduce((s, d) => s + d.Monto, 0)),
      suma_total_a_pagar: money(simple.reduce((s, d) => s + d.Total_a_pagar, 0)),
      suma_lo_pagado: money(simple.reduce((s, d) => s + d.Lo_pagado, 0)),
      suma_saldo: money(simple.reduce((s, d) => s + d.Saldo_pendiente, 0)),
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(simple), 'Activos');
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        excel: OUT,
        ...resumen[0],
        muestra: simple.slice(0, 2),
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
