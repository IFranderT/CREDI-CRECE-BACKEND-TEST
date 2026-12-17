require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [prs] = await p.query(
    `SELECT id, estado, deleted_at, plazo_semanas, tasa_interes_aplicada,
            monto_desembolsado, monto_total_pagar, cuota_semanal_base, saldo_pendiente,
            fecha_desembolso, numero_recibo_fisico, renovacion_previa_id, periodicidad, dias_de_cobro
     FROM Prestamos
     WHERE cliente_id = 'CC-217' AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC`
  );

  const out = [];
  for (const pr of prs) {
    const [hist] = await p.query(
      `SELECT id, semanas_extra, comentario, fecha_prorroga, deleted_at, nueva_cuota_semanal, saldo_anterior
       FROM Historial_Prorrogas
       WHERE prestamo_id = ?
       ORDER BY fecha_prorroga`,
      [pr.id]
    );
    const prorrogaActiva = hist
      .filter((h) => !h.deleted_at)
      .reduce((s, h) => s + Math.max(0, Number(h.semanas_extra) || 0), 0);
    const plazoTotal = Number(pr.plazo_semanas) || 0;
    const plazoBase = Math.max(0, plazoTotal - prorrogaActiva);

    let log = null;
    if (pr.renovacion_previa_id) {
      const [logs] = await p.query(
        `SELECT id, plazo_semanas, tasa_aplicada, monto_total_a_pagar, cuota_semanal,
                efectivo_entregar, fecha_renovacion, deleted_at
         FROM Renovaciones_Log
         WHERE prestamo_nuevo_id = ? AND deleted_at IS NULL
         ORDER BY fecha_renovacion DESC LIMIT 1`,
        [pr.id]
      );
      log = logs[0] || null;
    }

    out.push({
      prestamo_id: pr.id,
      estado: pr.estado,
      recibo: pr.numero_recibo_fisico,
      es_renovacion: !!pr.renovacion_previa_id,
      fecha_desembolso: pr.fecha_desembolso,
      plazo_semanas_en_prestamo: plazoTotal,
      semanas_prorroga_historial: prorrogaActiva,
      plazo_base_inferido: plazoBase,
      tasa: Number(pr.tasa_interes_aplicada),
      desembolso: Number(pr.monto_desembolsado),
      total: Number(pr.monto_total_pagar),
      cuota_semanal_base: Number(pr.cuota_semanal_base),
      saldo: Number(pr.saldo_pendiente),
      periodicidad: pr.periodicidad,
      dias: pr.dias_de_cobro,
      historial_prorrogas: hist.map((h) => ({
        semanas_extra: h.semanas_extra,
        comentario: h.comentario,
        fecha: h.fecha_prorroga,
        borrada: !!h.deleted_at,
      })),
      log_renovacion: log
        ? {
            plazo_en_log: log.plazo_semanas,
            tasa: Number(log.tasa_aplicada),
            total: Number(log.monto_total_a_pagar),
            cuota: Number(log.cuota_semanal),
          }
        : null,
    });
  }

  console.log(JSON.stringify({ cliente: 'CC-217', creditos: out }, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
