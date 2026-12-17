/**
 * Saldos de cartera activa al corte 31-ago-2026.
 * Orden: código CC ascendente. Incluye cobrador y días de cobro.
 *
 *   node src/scripts/exportar-saldos-activos-31082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const CORTE = '2026-08-31';
const OUT = path.join(__dirname, '../../../Saldos_activos_31-08-2026.xlsx');

const money = (n) => Number(Number(n || 0).toFixed(2));

function formatDias(raw) {
  if (!raw) return '';
  let arr = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return String(raw);
    }
  }
  if (!Array.isArray(arr)) return String(raw);
  const map = {
    LUNES: 'Lunes',
    MARTES: 'Martes',
    MIERCOLES: 'Miércoles',
    JUEVES: 'Jueves',
    VIERNES: 'Viernes',
    SABADO: 'Sábado',
    DOMINGO: 'Domingo',
  };
  return arr.map((d) => map[String(d).toUpperCase()] || d).join(', ');
}

(async () => {
  const rows = await query(`
    SELECT
      c.id AS codigo,
      CAST(SUBSTRING(c.id, 4) AS UNSIGNED) AS num_id,
      c.nombre_completo,
      c.cedula,
      c.telefono,
      u.nombre_completo AS cobrador,
      p.saldo_pendiente,
      p.monto_desembolsado,
      p.monto_total_pagar,
      p.cuota_semanal_base,
      p.plazo_semanas,
      p.tasa_interes_aplicada,
      p.dias_de_cobro,
      DATE_FORMAT(p.fecha_desembolso, '%Y-%m-%d') AS fecha_desembolso,
      p.numero_recibo_fisico AS recibo,
      COALESCE((
        SELECT SUM(h.semanas_extra)
        FROM Historial_Prorrogas h
        WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
      ), 0) AS prorroga_semanas
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    ORDER BY num_id ASC, c.id ASC
  `);

  const datos = rows.map((r) => {
    const saldo = money(r.saldo_pendiente);
    const total = money(r.monto_total_pagar);
    const prorroga = Number(r.prorroga_semanas) || 0;
    const plazo = Number(r.plazo_semanas) || 0;
    return {
      Codigo: r.codigo,
      Cliente: r.nombre_completo,
      Cedula: r.cedula || '',
      Telefono: r.telefono || '',
      Cobrador: r.cobrador || '',
      Dias_cobro: formatDias(r.dias_de_cobro),
      Saldo: saldo,
      Cuota: money(r.cuota_semanal_base),
      Monto_desembolso: money(r.monto_desembolsado),
      Total_a_pagar: total,
      Plazo_semanas: plazo,
      Prorroga_semanas: prorroga,
      Tasa_pct: money(Number(r.tasa_interes_aplicada) * 100),
      Fecha_desembolso: r.fecha_desembolso,
      Recibo: r.recibo || '',
    };
  });

  const resumen = [
    {
      fecha_corte: CORTE,
      generado: new Date().toISOString(),
      clientes_activos: datos.length,
      suma_saldos: money(datos.reduce((s, d) => s + d.Saldo, 0)),
      suma_total_a_pagar: money(datos.reduce((s, d) => s + d.Total_a_pagar, 0)),
      por_cobrador: [...new Set(datos.map((d) => d.Cobrador))].join(' · '),
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(datos), 'Saldos_activos');
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        excel: OUT,
        corte: CORTE,
        activos: datos.length,
        suma_saldos: resumen[0].suma_saldos,
        primeros: datos.slice(0, 3).map((d) => ({ Codigo: d.Codigo, Saldo: d.Saldo, Cobrador: d.Cobrador })),
        ultimos: datos.slice(-3).map((d) => ({ Codigo: d.Codigo, Saldo: d.Saldo, Cobrador: d.Cobrador })),
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
