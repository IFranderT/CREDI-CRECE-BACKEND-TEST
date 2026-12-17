require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

function horaNic(d) {
  if (!d) return null;
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  // Todas las prorrogas de CC-217 (cualquier fecha)
  const [todas] = await p.query(
    `SELECT h.id, h.prestamo_id, h.semanas_extra, h.comentario, h.fecha_prorroga,
            h.deleted_at, h.nueva_cuota_semanal, h.saldo_anterior,
            pr.estado, pr.plazo_semanas, pr.numero_recibo_fisico, pr.renovacion_previa_id,
            pr.monto_total_pagar, pr.tasa_interes_aplicada, pr.saldo_pendiente, pr.deleted_at AS pr_deleted
     FROM Historial_Prorrogas h
     JOIN Prestamos pr ON pr.id = h.prestamo_id
     WHERE pr.cliente_id = 'CC-217'
     ORDER BY h.fecha_prorroga DESC`
  );

  // Prorrogas de hoy (Nicaragua) en toda la cartera — por si no cayó en CC-217
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Managua' });
  const { inicio, fin } = rangoDiaLocal(hoy);
  const [hoyRows] = await p.query(
    `SELECT h.id, h.prestamo_id, h.semanas_extra, h.comentario, h.fecha_prorroga, h.deleted_at,
            c.id AS cliente_id, c.nombre_completo,
            pr.estado, pr.plazo_semanas, pr.numero_recibo_fisico, pr.saldo_pendiente
     FROM Historial_Prorrogas h
     JOIN Prestamos pr ON pr.id = h.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE h.fecha_prorroga >= ? AND h.fecha_prorroga < ?
     ORDER BY h.fecha_prorroga DESC
     LIMIT 40`,
    [inicio, fin]
  );

  // Activos CC-217 ahora
  const [activos] = await p.query(
    `SELECT id, estado, plazo_semanas, numero_recibo_fisico, saldo_pendiente,
            monto_total_pagar, tasa_interes_aplicada, deleted_at, renovacion_previa_id,
            (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas
             WHERE prestamo_id = Prestamos.id AND deleted_at IS NULL) AS sem_prorroga
     FROM Prestamos
     WHERE cliente_id = 'CC-217' AND estado = 'Activo'
     ORDER BY fecha_desembolso, id`
  );

  console.log(
    JSON.stringify(
      {
        hoy_nicaragua: hoy,
        activos_cc217: activos.map((a) => ({
          id: a.id,
          recibo: a.numero_recibo_fisico,
          plazo: a.plazo_semanas,
          prorroga: Number(a.sem_prorroga),
          base: a.plazo_semanas - Number(a.sem_prorroga),
          tasa: Number(a.tasa_interes_aplicada),
          total: Number(a.monto_total_pagar),
          saldo: Number(a.saldo_pendiente),
          deleted: !!a.deleted_at,
        })),
        prorrogas_cc217_todas: todas.map((h) => ({
          prestamo_id: h.prestamo_id,
          recibo: h.numero_recibo_fisico,
          estado_prestamo: h.estado,
          prestamo_deleted: !!h.pr_deleted,
          semanas_extra: h.semanas_extra,
          comentario: h.comentario,
          hora: horaNic(h.fecha_prorroga),
          borrada: !!h.deleted_at,
          plazo_actual_prestamo: h.plazo_semanas,
        })),
        prorrogas_hoy_sistema: hoyRows.map((h) => ({
          cliente: h.cliente_id,
          nombre: h.nombre_completo,
          prestamo_id: h.prestamo_id,
          recibo: h.numero_recibo_fisico,
          semanas: h.semanas_extra,
          comentario: h.comentario,
          hora: horaNic(h.fecha_prorroga),
          borrada: !!h.deleted_at,
          plazo: h.plazo_semanas,
        })),
      },
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
