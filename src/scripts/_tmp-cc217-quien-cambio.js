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

  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Managua' });
  const { inicio, fin } = rangoDiaLocal(hoy);

  const ids = [
    '084edde7-b161-4cd4-be48-f53f659fdd2b',
    '3bd0cef6-ccd3-4054-90b1-8840cdcbfe72',
  ];

  for (const id of ids) {
    const [[pr]] = await p.query(
      `SELECT id, plazo_semanas, tasa_interes_aplicada, monto_total_pagar, cuota_semanal_base,
              saldo_pendiente, updated_at, numero_recibo_fisico, estado
       FROM Prestamos WHERE id = ?`,
      [id]
    );
    const [[log]] = await p.query(
      `SELECT id, plazo_semanas, tasa_aplicada, monto_total_a_pagar, cuota_semanal, updated_at, fecha_renovacion
       FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? ORDER BY fecha_renovacion DESC LIMIT 1`,
      [id]
    );
    console.log(
      JSON.stringify(
        {
          prestamo: {
            ...pr,
            tasa: Number(pr.tasa_interes_aplicada),
            total: Number(pr.monto_total_pagar),
            cuota: Number(pr.cuota_semanal_base),
            updated_nic: horaNic(pr.updated_at),
          },
          log: log
            ? {
                ...log,
                tasa: Number(log.tasa_aplicada),
                total: Number(log.monto_total_a_pagar),
                cuota: Number(log.cuota_semanal),
                updated_nic: horaNic(log.updated_at),
              }
            : null,
        },
        null,
        2
      )
    );
  }

  // Cualquier Historial_Prorrogas hoy (sin filtro deleted) y correcciones recientes
  const [histHoy] = await p.query(
    `SELECT COUNT(*) n FROM Historial_Prorrogas WHERE fecha_prorroga >= ? AND fecha_prorroga < ?`,
    [inicio, fin]
  );
  console.log('hist_prorroga_hoy_count', histHoy[0]);

  // Buscar si el fantasma se corrigió vía corregir (log updated hoy)
  const [logsHoy] = await p.query(
    `SELECT rl.id, rl.prestamo_nuevo_id, rl.plazo_semanas, rl.tasa_aplicada, rl.monto_total_a_pagar,
            rl.updated_at, c.id AS cliente_id, c.nombre_completo
     FROM Renovaciones_Log rl
     JOIN Prestamos pr ON pr.id = rl.prestamo_nuevo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE rl.updated_at >= ? AND rl.updated_at < ?
       AND c.id = 'CC-217'
     ORDER BY rl.updated_at DESC`,
    [inicio, fin]
  );
  console.log('logs_cc217_updated_hoy', JSON.stringify(logsHoy, null, 2));

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
