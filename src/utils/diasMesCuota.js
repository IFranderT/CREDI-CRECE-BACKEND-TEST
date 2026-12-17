/**
 * Cuota DIAS_MES por visitas reales (desembolso → vencimiento).
 * Espejo de app-financiera/src/utils/diasMesCuota.js
 */
const { fechaDiaDelMes } = require('./frecuenciaCobro');

const SEMANAS_POR_MES = 4;

const fechaAISO = (fecha) => {
  if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) return null;
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const day = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const contarVisitasDiasMesEnPlazo = (fechaDesembolsoISO, plazoSemanas, diasMes) => {
  const inicioStr = String(fechaDesembolsoISO || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  if (!inicioStr) return 0;
  const inicio = new Date(`${inicioStr}T12:00:00`);
  if (Number.isNaN(inicio.getTime())) return 0;
  const plazo = Math.min(Math.max(1, Number(plazoSemanas) || 1), 520);
  const venc = new Date(inicio.getTime());
  venc.setDate(venc.getDate() + plazo * 7);
  const vencISO = fechaAISO(venc);
  if (!vencISO) return 0;

  const dias = (Array.isArray(diasMes) ? diasMes : []).map(Number).filter((n) => n >= 1 && n <= 31);
  if (!dias.length) return 0;

  const seen = new Set();
  let y = inicio.getFullYear();
  let m = inicio.getMonth();
  const endY = venc.getFullYear();
  const endM = venc.getMonth();
  const maxIter = (endY - y) * 12 + (endM - m) + 3;

  for (let i = 0; i < maxIter; i += 1) {
    for (const diaMes of dias) {
      const fecha = fechaDiaDelMes(y, m, diaMes);
      const fechaISO = fechaAISO(fecha);
      if (!fechaISO) continue;
      if (fechaISO <= inicioStr) continue;
      if (fechaISO > vencISO) continue;
      seen.add(fechaISO);
    }
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    if (y > endY || (y === endY && m > endM + 1)) break;
  }
  return seen.size;
};

const resolverCuotaPorVisitaDiasMes = (montoTotalPagar, plazoSemanas, diasMes, opts = {}) => {
  const total = Number(montoTotalPagar) || 0;
  const nums = (Array.isArray(diasMes) ? diasMes : [])
    .map(Number)
    .filter((x) => x >= 1 && x <= 31);
  const n = nums.length || 1;
  const fecha =
    opts.fecha_desembolso || opts.fechaDesembolso || opts.fechaInicio || opts.fecha_inicio || null;
  const visitasReales = fecha ? contarVisitasDiasMesEnPlazo(fecha, plazoSemanas, diasMes) : 0;
  if (visitasReales > 0 && total > 0) {
    return {
      visitas: visitasReales,
      cuotaPorDiaDeCobro: Number((total / visitasReales).toFixed(2)),
      fuente: 'agenda_real',
    };
  }
  const visitasEst = Math.max(1, Math.round((Number(plazoSemanas) / SEMANAS_POR_MES) * n));
  return {
    visitas: visitasEst,
    cuotaPorDiaDeCobro: total > 0 ? Number((total / visitasEst).toFixed(2)) : 0,
    fuente: 'estimado',
  };
};

module.exports = {
  contarVisitasDiasMesEnPlazo,
  resolverCuotaPorVisitaDiasMes,
};
