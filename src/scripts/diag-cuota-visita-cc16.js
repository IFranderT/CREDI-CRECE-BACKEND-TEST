/**
 * Solo consulta: por qué CC-16 muestra 2300 c/u y si hay más casos.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

function parseDias(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw == null) return [];
  if (typeof raw === 'string') {
    try {
      const j = JSON.parse(raw);
      return Array.isArray(j) ? j : [];
    } catch {
      return String(raw)
        .split(/[,|;]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

(async () => {
  const cc16 = await query(
    `SELECT p.id, c.id AS cliente_id, c.nombre_completo,
            p.cuota_semanal_base, p.monto_total_pagar, p.plazo_semanas,
            p.dias_de_cobro, p.periodicidad, p.frecuencia_semana, p.estado,
            p.fecha_desembolso, p.numero_recibo_fisico
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE c.id = 'CC-16' AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso DESC
     LIMIT 3`
  );
  console.log('=== CC-16 ===');
  for (const p of cc16) {
    const dias = parseDias(p.dias_de_cobro);
    const n = dias.length || 1;
    const cuota = Number(p.cuota_semanal_base);
    const total = Number(p.monto_total_pagar);
    const plazo = Number(p.plazo_semanas);
    const esperada = Number((cuota / n).toFixed(2));
    // Fórmula DIAS_MES con 2 días/mes (quincenal): visitasEst = round((plazo/4)*2)
    const visitasQuincena = Math.max(1, Math.round((plazo / 4) * 2));
    const falsoQuincena = Number((total / visitasQuincena).toFixed(2));
    console.log({
      id: p.id,
      estado: p.estado,
      recibo: p.numero_recibo_fisico,
      desembolso: p.fecha_desembolso,
      cuota,
      total,
      plazo,
      periodicidad: p.periodicidad,
      frecuencia_semana: p.frecuencia_semana,
      dias,
      n_dias: n,
      c_u_correcta_semanal: esperada,
      visitas_si_quincena: visitasQuincena,
      c_u_si_quincena: falsoQuincena,
      match_recibo_2300: falsoQuincena === 2300,
    });
  }

  const activos = await query(
    `SELECT c.id AS cliente_id, c.nombre_completo,
            p.cuota_semanal_base, p.monto_total_pagar, p.plazo_semanas,
            p.dias_de_cobro, p.periodicidad, p.frecuencia_semana,
            p.numero_recibo_fisico, p.fecha_desembolso
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.estado = 'Activo' AND p.deleted_at IS NULL`
  );

  const multiDia = [];
  const freqMismatch = [];
  for (const p of activos) {
    const dias = parseDias(p.dias_de_cobro);
    const n = dias.length;
    if (n < 2) continue;
    const cuota = Number(p.cuota_semanal_base);
    const total = Number(p.monto_total_pagar);
    const plazo = Number(p.plazo_semanas);
    const esp = Number((cuota / n).toFixed(2));
    const visitasQ = Math.max(1, Math.round((plazo / 4) * 2));
    const falso = Number((total / visitasQ).toFixed(2));
    const row = {
      cliente: p.cliente_id,
      nombre: p.nombre_completo,
      dias: n,
      freq: p.frecuencia_semana,
      per: p.periodicidad,
      cuota,
      esp,
      falso_quincena: falso,
      visitas_q: visitasQ,
      recibo: p.numero_recibo_fisico,
    };
    if (n >= 5 || Number(p.frecuencia_semana) >= 5) multiDia.push(row);
    if (Number(p.frecuencia_semana) === 1 && n >= 2) freqMismatch.push(row);
  }

  console.log('\n=== Activos Lun–Vie/Sáb (multi-día ≥5) — huella aritmética del recibo erróneo ===');
  console.log('count', multiDia.length);
  multiDia
    .sort((a, b) => a.cliente.localeCompare(b.cliente, undefined, { numeric: true }))
    .forEach((r) =>
      console.log(
        `${r.cliente} | ${r.nombre} | dias=${r.dias} freq=${r.freq} ${r.per} | cuota=${r.cuota} | c/u ok=${r.esp} | si_quincena=${r.falso_quincena} (${r.visitas_q} vis)`
      )
    );

  console.log('\n=== Activos con varios días pero frecuencia_semana=1 ===');
  console.log('count', freqMismatch.length);
  freqMismatch.forEach((r) =>
    console.log(
      `${r.cliente} | ${r.nombre} | dias=${r.dias} | cuota=${r.cuota} | c/u ok=${r.esp} | si_div_freq1=${r.cuota}`
    )
  );

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
