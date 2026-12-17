require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const calcularMesesFinancieros = (plazoSemanas) => Number(plazoSemanas) / 4;

const VALIDO = '084edde7-b161-4cd4-be48-f53f659fdd2b';
const ANT = '50127cca-c775-4eed-8520-bc4e3c4b4345';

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
    `SELECT id, monto_desembolsado, monto_total_pagar, cuota_semanal_base, saldo_pendiente,
            plazo_semanas, tasa_interes_aplicada, dias_de_cobro, periodicidad, frecuencia_semana,
            fecha_desembolso, numero_recibo_fisico, estado
     FROM Prestamos WHERE id = ?`,
    [VALIDO]
  );
  const [[ant]] = await p.query(
    `SELECT id, monto_desembolsado, monto_total_pagar, cuota_semanal_base, plazo_semanas,
            tasa_interes_aplicada, dias_de_cobro, periodicidad, frecuencia_semana
     FROM Prestamos WHERE id = ?`,
    [ANT]
  );
  const [[log]] = await p.query(
    `SELECT * FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? LIMIT 1`,
    [VALIDO]
  );
  const [hist] = await p.query(
    `SELECT id, semanas_extra, nueva_cuota_semanal, saldo_anterior, comentario, deleted_at
     FROM Historial_Prorrogas WHERE prestamo_id = ?`,
    [VALIDO]
  );

  const monto = Number(pr.monto_desembolsado);
  const plazo = Number(pr.plazo_semanas);
  const total = Number(pr.monto_total_pagar);
  const cuotaDb = Number(pr.cuota_semanal_base);
  const dias = typeof pr.dias_de_cobro === 'string' ? JSON.parse(pr.dias_de_cobro) : pr.dias_de_cobro;
  const tasaGlobal = Number(pr.tasa_interes_aplicada);
  const meses = calcularMesesFinancieros(plazo);
  const tasaMensualImplied = meses > 0 ? tasaGlobal / meses : null;

  // Cómo calcularía el engine para DIAS_MES 15/30
  const calcDiasMes = calcularCuotaYDistribucion(monto, plazo, dias, tasaMensualImplied || 0.1, {
    periodicidad: 'DIAS_MES',
    tipo_frecuencia: 'DIAS_MES',
    dias_mes: dias,
  });
  // Si lo tratara como semanal “cuota = total/plazo”
  const cuotaTotalEntrePlazo = Number((total / plazo).toFixed(2));
  // Visitas estimadas DIAS_MES: meses * 2 días
  const visitasEst = Math.max(1, Math.round(meses * (Array.isArray(dias) ? dias.length : 2)));
  const cuotaPorVisita = Number((total / visitasEst).toFixed(2));

  console.log(
    JSON.stringify(
      {
        prestamo_nuevo: {
          ...pr,
          monto,
          total,
          cuota_en_bd: cuotaDb,
          dias,
          meses_financieros: meses,
          tasa_mensual_implicita: tasaMensualImplied,
        },
        prestamo_anterior_referencia: {
          cuota: Number(ant.cuota_semanal_base),
          total: Number(ant.monto_total_pagar),
          plazo: ant.plazo_semanas,
          dias: ant.dias_de_cobro,
          periodicidad: ant.periodicidad,
          frecuencia: ant.frecuencia_semana,
        },
        log_renovacion: {
          cuota_semanal: Number(log.cuota_semanal),
          total: Number(log.monto_total_a_pagar),
          tasa: Number(log.tasa_aplicada),
          plazo: log.plazo_semanas,
          efectivo: Number(log.efectivo_entregar),
        },
        historial_prorroga: hist,
        interpretacion: {
          cuota_bd_es: 'cuota_semanal_base = total/plazo_semanas (lógica semanal)',
          total_div_plazo: cuotaTotalEntrePlazo,
          coincide_con_bd: Math.abs(cuotaDb - cuotaTotalEntrePlazo) < 0.02,
          calc_engine_dias_mes: {
            cuotaSemanalBase: calcDiasMes.cuotaSemanalBase,
            cuotaPorDiaDeCobro: calcDiasMes.cuotaPorDiaDeCobro,
            tasaInteresAplicada: calcDiasMes.tasaInteresAplicada,
            montoTotalPagar: calcDiasMes.montoTotalPagar,
            periodicidad: calcDiasMes.periodicidad,
            tipo: calcDiasMes.tipo_frecuencia,
          },
          cuota_por_visita_15_30: {
            visitas_estimadas: visitasEst,
            cuota_por_visita: cuotaPorVisita,
            nota: 'En DIAS_MES lo que se cobra cada 15/30 suele ser cuotaPorDiaDeCobro, no cuota_semanal_base',
          },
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
