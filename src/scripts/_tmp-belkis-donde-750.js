require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

const VALIDO = '084edde7-b161-4cd4-be48-f53f659fdd2b';
const CLIENTE = 'CC-217';

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [[pr]] = await p.query(
    `SELECT id, cliente_id, monto_desembolsado, monto_total_pagar, cuota_semanal_base,
            saldo_pendiente, plazo_semanas, tasa_interes_aplicada, dias_de_cobro,
            periodicidad, frecuencia_semana, fecha_desembolso, numero_recibo_fisico
     FROM Prestamos WHERE id = ?`,
    [VALIDO]
  );

  const [[log]] = await p.query(
    `SELECT id, cuota_semanal, monto_total_a_pagar, tasa_aplicada, plazo_semanas,
            efectivo_entregar, nuevo_desembolso, saldo_pendiente_anterior
     FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? LIMIT 1`,
    [VALIDO]
  );

  let cuotas = [];
  try {
    const [rows] = await p.query(
      `SELECT id, fecha_programada, monto_programado, monto_pagado, estado, deleted_at
       FROM Cuotas_Calendario WHERE prestamo_id = ? ORDER BY fecha_programada`,
      [VALIDO]
    );
    cuotas = rows;
  } catch (e) {
    cuotas = { error: e.message };
  }

  // Campos numéricos que valen exactamente 750 en tablas relacionadas
  const [pagos750] = await p.query(
    `SELECT 'Pagos' AS tbl, id, monto_pagado AS valor, fecha_pago AS ref
     FROM Pagos WHERE prestamo_id = ? AND ABS(monto_pagado - 750) < 0.02
     UNION ALL
     SELECT 'Prestamos.cuota_semanal_base', id, cuota_semanal_base, updated_at
     FROM Prestamos WHERE id = ? AND ABS(cuota_semanal_base - 750) < 0.02
     UNION ALL
     SELECT 'Renovaciones_Log.cuota_semanal', id, cuota_semanal, fecha_renovacion
     FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? AND ABS(cuota_semanal - 750) < 0.02`,
    [VALIDO, VALIDO, VALIDO]
  );

  console.log(
    JSON.stringify(
      {
        prestamo: {
          cuota_semanal_base: Number(pr.cuota_semanal_base),
          total: Number(pr.monto_total_pagar),
          plazo: pr.plazo_semanas,
          periodicidad: pr.periodicidad,
          dias: pr.dias_de_cobro,
          frecuencia_semana: pr.frecuencia_semana,
          formula_implicita: `${Number(pr.monto_total_pagar)} / ${pr.plazo_semanas} = ${Number(
            (Number(pr.monto_total_pagar) / pr.plazo_semanas).toFixed(2)
          )}`,
        },
        renovaciones_log: {
          cuota_semanal: Number(log?.cuota_semanal),
          total: Number(log?.monto_total_a_pagar),
        },
        cuotas_calendario: Array.isArray(cuotas)
          ? {
              n: cuotas.length,
              montos: [...new Set(cuotas.map((c) => Number(c.monto_programado)))],
              filas: cuotas.map((c) => ({
                fecha: c.fecha_programada,
                monto: Number(c.monto_programado),
                estado: c.estado,
                borrada: !!c.deleted_at,
              })),
            }
          : cuotas,
        donde_aparece_750: pagos750,
        comprobante_mostraba: {
          cuota_por_visita: 1500,
          visitas: 5,
          nota: 'El PDF/comprobante NO lee cuota_semanal_base a ciegas; recalcula cuotaPorDia (total÷visitasEst o agenda)',
        },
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
