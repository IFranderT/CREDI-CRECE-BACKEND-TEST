require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { buildCumplimientoBatch } = require('../utils/agendaCobrador');
const { fechaCalendarioISO, diaCobroDeFecha } = require('../utils/diasCobro');

function addDaysISO(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

(async () => {
  const hoy = fechaCalendarioISO();
  // Últimos 14 días calendario (incluye hoy)
  const dias = [];
  for (let i = 13; i >= 0; i -= 1) dias.push(addDaysISO(hoy, -i));

  const cobradores = await query(
    `SELECT u.id, u.nombre_completo, r.nombre AS rol FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE r.nombre IN ('COBRADOR', 'ADMIN') AND u.activo = 1
     ORDER BY CASE WHEN r.nombre = 'ADMIN' THEN 0 ELSE 1 END, u.nombre_completo`
  );

  console.log(`Hoy sistema: ${hoy}`);
  console.log('Clientes con día de cobro ese día y SIN cobro ni "no pago" (pendientes)\n');

  for (const fecha of dias) {
    const batch = await buildCumplimientoBatch(query, cobradores, fecha, { incluirVisitas: true });
    const pendientes = [];
    const noPago = [];
    for (const cob of batch.cobradores) {
      for (const v of cob.visitas || []) {
        if (!v.toca_hoy) continue;
        if (v.estado_visita === 'pendiente') {
          pendientes.push({
            cobrador: cob.cobrador,
            cliente: v.nombre_completo,
            codigo: v.cliente_id,
            cuota: v.monto_sugerido ?? v.monto_programado,
            saldo: v.saldo_pendiente,
          });
        } else if (v.estado_visita === 'no_pago') {
          noPago.push({
            cobrador: cob.cobrador,
            cliente: v.nombre_completo,
            codigo: v.cliente_id,
            motivo: v.motivo_no_pago,
          });
        }
      }
    }

    const diaNom = diaCobroDeFecha(fecha);
    // Saltar domingos si no hay nadie (opcional: mostrar todos)
    console.log(`=== ${fecha} (${diaNom}) ===`);
    console.log(`  Pendientes (toca día, sin visitar): ${pendientes.length}`);
    console.log(`  No pago registrado: ${noPago.length}`);
    if (pendientes.length) {
      for (const p of pendientes) {
        console.log(
          `  · [${p.codigo}] ${p.cliente} | ${p.cobrador} | cuota~${Number(p.cuota || 0).toFixed(2)} | saldo ${Number(p.saldo || 0).toFixed(2)}`
        );
      }
    }
    if (noPago.length) {
      console.log('  -- No pago --');
      for (const p of noPago) {
        console.log(`  · [${p.codigo}] ${p.cliente} | ${p.cobrador} | ${p.motivo || '—'}`);
      }
    }
    console.log('');
  }

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
