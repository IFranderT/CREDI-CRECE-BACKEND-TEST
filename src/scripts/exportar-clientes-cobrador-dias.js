/**
 * Excel: clientes activos (con préstamo Activo) + cobrador + días de cobro (nube).
 *
 *   node src/scripts/exportar-clientes-cobrador-dias.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const OUT = path.join(__dirname, '../../../Clientes_cobrador_dias_cobro.xlsx');

function diasTxt(raw) {
  if (raw == null || raw === '') return '';
  let arr = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return String(raw);
    }
  }
  if (Array.isArray(arr)) return arr.filter(Boolean).join(', ');
  return String(arr);
}

async function main() {
  const rows = await query(`
    SELECT
      c.id AS codigo,
      c.nombre_completo AS cliente,
      c.cedula,
      c.telefono,
      u.nombre_completo AS cobrador,
      u.email AS cobrador_email,
      c.cobrador_id,
      p.dias_de_cobro,
      p.periodicidad,
      ROUND(p.monto_desembolsado, 2) AS monto,
      ROUND(p.saldo_pendiente, 2) AS saldo,
      DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso, '+00:00', '-06:00'), '%Y-%m-%d') AS fecha_desembolso,
      CASE WHEN p.renovacion_previa_id IS NULL THEN 'NO' ELSE 'SI' END AS renovacion,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM Ruta_Clientes rc
          JOIN Rutas r ON r.id = rc.ruta_id AND r.cobrador_id = c.cobrador_id AND r.activa = 1
          WHERE rc.cliente_id = c.id
        ) THEN 'SI' ELSE 'NO'
      END AS en_ruta_cobrador
    FROM Clientes c
    JOIN Prestamos p ON p.cliente_id = c.id
      AND p.deleted_at IS NULL AND p.estado = 'Activo'
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL
    ORDER BY
      COALESCE(u.nombre_completo, u.email, 'ZZZ'),
      CAST(SUBSTRING(c.id, 4) AS UNSIGNED),
      c.id
  `);

  const detalle = rows.map((r) => ({
    Codigo: r.codigo,
    Cliente: r.cliente,
    Cedula: r.cedula || '',
    Telefono: r.telefono || '',
    Cobrador: r.cobrador || r.cobrador_email || r.cobrador_id || '(sin asignar)',
    Cobrador_email: r.cobrador_email || '',
    Dias_de_cobro: diasTxt(r.dias_de_cobro),
    Periodicidad: r.periodicidad || '',
    En_ruta: r.en_ruta_cobrador,
    Monto: Number(r.monto),
    Saldo: Number(r.saldo),
    Fecha_desembolso: r.fecha_desembolso,
    Renovacion: r.renovacion,
  }));

  const porCob = {};
  for (const d of detalle) {
    const k = d.Cobrador;
    if (!porCob[k]) porCob[k] = { Cobrador: k, clientes: 0, saldo: 0 };
    porCob[k].clientes += 1;
    porCob[k].saldo += d.Saldo;
  }
  const resumenCob = Object.values(porCob)
    .map((x) => ({
      Cobrador: x.Cobrador,
      Clientes: x.clientes,
      Saldo: Number(x.saldo.toFixed(2)),
    }))
    .sort((a, b) => b.Clientes - a.Clientes);

  const resumen = [
    {
      fecha_generacion: new Date().toISOString(),
      clientes_activos: detalle.length,
      sin_ruta: detalle.filter((d) => d.En_ruta === 'NO').length,
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumenCob), 'Por_cobrador');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detalle), 'Clientes');
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        excel: OUT,
        ...resumen[0],
        por_cobrador: resumenCob,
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
