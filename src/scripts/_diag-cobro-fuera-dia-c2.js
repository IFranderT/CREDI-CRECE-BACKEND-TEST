/** READ-ONLY: cobros fuera de día de cobrador 2 hoy. */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');
const { incluyeDiaEnFecha, diaCobroDeFecha, montoVisitaHoy } = require('../utils/diasCobro');
const {
  seleccionarCuotaAgenda,
  montoCobroDelDia,
  pendienteCuota,
} = require('../utils/cuotasCalendario');
const { esCuotaDiaDesembolso } = require('../utils/diasCobro');

const HOY = process.argv[2] || '2026-07-27';

function parseDias(raw) {
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const j = JSON.parse(raw);
    if (Array.isArray(j)) return j;
  } catch {
    /* csv */
  }
  return String(raw)
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  console.log('Fecha', HOY, 'día', diaCobroDeFecha(HOY));

  const [cob] = await conn.query(
    `SELECT u.id, u.nombre_completo, u.email FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE r.nombre = 'COBRADOR' ORDER BY u.nombre_completo`
  );
  console.log('Cobradores:', cob.map((c) => `${c.email} · ${c.nombre_completo} · ${c.id}`).join('\n'));

  // cobrador2: email cobrador2 or nombre contiene 2
  const c2 = cob.find(
    (c) =>
      String(c.email || '').toLowerCase().includes('cobrador2') ||
      /cobrador\s*2/i.test(c.nombre_completo || '')
  );
  if (!c2) {
    console.log('No se encontró cobrador 2');
    await conn.end();
    return;
  }
  console.log('\nCobrador 2 =', c2.nombre_completo, c2.email, c2.id);

  const [pagos] = await conn.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.registrado_por_admin,
            pg.cobrador_id, pg.operador_id,
            cl.nombre_completo, cl.cedula, cl.id AS cliente_id,
            p.id AS prestamo_id, p.saldo_pendiente, p.cuota_semanal_base, p.dias_de_cobro,
            p.periodicidad, p.monto_total_pagar, p.estado, p.fecha_desembolso,
            u.nombre_completo AS cobrador_nombre, u.email AS cobrador_email
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes cl ON cl.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.cobrador_id = ?
       AND DATE(CONVERT_TZ(pg.fecha_pago, '+00:00', 'America/Managua')) = ?
     ORDER BY pg.fecha_pago`,
    [c2.id, HOY]
  );

  console.log('\nPagos cobrador2 hoy:', pagos.length);

  const fuera = [];
  for (const pg of pagos) {
    const dias = pg.dias_de_cobro;
    const tocaba = incluyeDiaEnFecha(HOY, dias, pg.periodicidad);
    // Cloud aún puede no tener tipo_cobro; fuera de día = no tocaba por frecuencia
    const esFuera = !tocaba;

    const [cuotas] = await conn.query(
      `SELECT id, prestamo_id, monto_programado, monto_pagado, fecha_programada, estado
       FROM Cuotas_Calendario
       WHERE prestamo_id = ? AND deleted_at IS NULL
         AND estado IN ('Programada','Parcial','Pagada')
       ORDER BY fecha_programada ASC`,
      [pg.prestamo_id]
    );

    const prestamo = {
      id: pg.prestamo_id,
      cuota_semanal_base: pg.cuota_semanal_base,
      dias_de_cobro: pg.dias_de_cobro,
      periodicidad: pg.periodicidad,
      fecha_desembolso: pg.fecha_desembolso,
      saldo_pendiente: pg.saldo_pendiente,
    };
    const cuotaAgenda = seleccionarCuotaAgenda(
      cuotas.filter((c) => ['Programada', 'Parcial'].includes(c.estado) || String(c.fecha_programada).slice(0, 10) <= HOY),
      prestamo,
      HOY,
      esCuotaDiaDesembolso,
      montoVisitaHoy
    );
    // Also try with all pending-ish
    const cuotaPend = seleccionarCuotaAgenda(
      cuotas.filter((c) => ['Programada', 'Parcial'].includes(c.estado)),
      prestamo,
      HOY,
      esCuotaDiaDesembolso,
      montoVisitaHoy
    );
    const cuota = cuotaAgenda || cuotaPend;
    const visita = montoVisitaHoy(pg.cuota_semanal_base, pg.dias_de_cobro);
    const esperado = cuota ? Number(montoCobroDelDia(cuota, prestamo, montoVisitaHoy) || 0) : visita;
    const pend = cuota ? pendienteCuota(cuota) : null;

    // pagos recientes same loan to see context
    const [hist] = await conn.query(
      `SELECT monto_pagado, fecha_pago
       FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
       ORDER BY fecha_pago DESC LIMIT 5`,
      [pg.prestamo_id]
    );

    const row = {
      es_fuera_dia: esFuera,
      tocaba_hoy: tocaba,
      tipo_cobro: pg.tipo_cobro || '(no en nube)',
      cliente: pg.nombre_completo,
      cedula: pg.cedula,
      monto_cobrado: Number(pg.monto_pagado),
      hora: pg.fecha_pago,
      dias_cobro: typeof dias === 'string' ? dias : JSON.stringify(dias),
      cuota_semanal_base: Number(pg.cuota_semanal_base),
      monto_visita_teorica: visita,
      monto_esperado_cuota_agenda: esperado,
      pendiente_cuota: pend,
      cuota_fecha: cuota ? String(cuota.fecha_programada).slice(0, 10) : null,
      cuota_estado: cuota?.estado || null,
      cuota_programado: cuota ? Number(cuota.monto_programado) : null,
      cuota_ya_pagado: cuota ? Number(cuota.monto_pagado || 0) : null,
      saldo_actual: Number(pg.saldo_pendiente),
      justificacion: null,
      historial_pagos: hist.map((h) => ({
        m: Number(h.monto_pagado),
        f: h.fecha_pago,
      })),
    };

    const monto = row.monto_cobrado;
    if (Math.abs(monto - esperado) <= 2) {
      row.justificacion = `Coincide con la cuota/visita del sistema (C$ ${esperado}).`;
    } else if (pend != null && Math.abs(monto - pend) <= 2) {
      row.justificacion = `Coincide con el pendiente de la cuota en agenda (C$ ${pend}).`;
    } else if (Math.abs(monto - visita) <= 2) {
      row.justificacion = `Coincide con monto de visita teórica cuota_semanal/días (C$ ${visita}).`;
    } else if (monto + 2 < esperado) {
      row.justificacion = `Parcial: cobró C$ ${monto} de ~C$ ${esperado} esperados (${((100 * monto) / (esperado || 1)).toFixed(0)}%).`;
    } else if (monto > esperado + 2) {
      row.justificacion = `Mayor que una cuota: cobró C$ ${monto} vs esperado C$ ${esperado} (posible varias cuotas u otro monto).`;
    } else {
      row.justificacion = `Monto libre / personalizado C$ ${monto}.`;
    }

    console.log('\n---');
    console.log(JSON.stringify(row, null, 2));
    if (esFuera) fuera.push(row);
  }

  console.log('\n===== RESUMEN FUERA DE DÍA =====');
  console.log('Cantidad:', fuera.length);
  for (const f of fuera) {
    console.log(
      `- ${f.cliente}: C$ ${f.monto_cobrado} | días ${f.dias_cobro} | tipo ${f.tipo_cobro} | ${f.justificacion}`
    );
  }

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
