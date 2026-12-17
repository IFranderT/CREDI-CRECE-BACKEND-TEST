require('dotenv').config();
const { query } = require('../config/db');
const { enriquecerPrestamosProrroga, armarReporteVencidos } = require('../utils/reporteVencidos');
const { fechaVencimientoCredito } = require('../utils/finanzasNube');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  console.log('hoy', hoyISO());
  const all = await query(
    `SELECT COUNT(*) AS n FROM Prestamos WHERE estado='Activo' AND deleted_at IS NULL`
  );
  console.log('total activos', all[0].n);

  const rows = await query(
    `SELECT p.*, c.nombre_completo, c.cedula,
            uc.nombre_completo AS cobrador
     FROM Prestamos p
     JOIN Clientes c ON p.cliente_id = c.id
     LEFT JOIN Usuarios uc ON c.cobrador_id = uc.id
     WHERE p.estado = 'Activo' AND p.deleted_at IS NULL`
  );
  console.log('rows', rows.length);

  // Sample raw dates
  const sample = rows.slice(0, 3).map((p) => ({
    nombre: p.nombre_completo,
    desembolso: p.fecha_desembolso,
    tipoDes: typeof p.fecha_desembolso,
    plazo: p.plazo_semanas,
    dias: p.dias_de_cobro,
    peri: p.periodicidad,
  }));
  console.log('sample raw', JSON.stringify(sample, null, 2));

  for (const p of rows.slice(0, 5)) {
    const venc = fechaVencimientoCredito(p.fecha_desembolso, p.plazo_semanas, p.dias_de_cobro, {
      periodicidad: p.periodicidad,
    });
    console.log('calc', p.nombre_completo?.slice(0, 30), 'des', String(p.fecha_desembolso).slice(0, 10), 'plazo', p.plazo_semanas, '->', venc);
  }

  const enr = await enriquecerPrestamosProrroga(rows);
  const vencidos = enr.filter((p) => p.vencido);
  console.log('enriquecidos vencidos', vencidos.length);
  console.log(
    'top',
    vencidos.slice(0, 8).map((p) => ({
      n: p.nombre_completo,
      v: p.fecha_vencimiento,
      d: p.dias_vencido,
      des: p.fecha_desembolso,
      plazo: p.plazo_semanas,
    }))
  );

  const rep = await armarReporteVencidos();
  console.log('reporte', rep.cantidad);

  // Heuristic: desembolso + plazo*7 < hoy
  let heur = 0;
  const hoy = hoyISO();
  for (const p of rows) {
    const des = String(p.fecha_desembolso).slice(0, 10);
    const d = new Date(`${des}T12:00:00`);
    d.setDate(d.getDate() + Number(p.plazo_semanas || 0) * 7);
    const fin = d.toISOString().slice(0, 10);
    if (hoy >= fin && Number(p.saldo_pendiente) > 0.01) heur += 1;
  }
  console.log('heuristica desembolso+plazo*7', heur);

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
