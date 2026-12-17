require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { montoVisitaHoy, debeSugerirCobroEnFecha } = require('../utils/diasCobro');

const ACNER = 'COB-mq879bqw';
const CLIENTE = 'CC-146';
const HOY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Managua' });

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const { inicio, fin } = rangoDiaLocal(HOY);

  const [[pr]] = await p.query(
    `SELECT pr.*, c.nombre_completo, c.cobrador_id
     FROM Prestamos pr
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pr.cliente_id = ? AND pr.estado = 'Activo' AND pr.deleted_at IS NULL
     LIMIT 1`,
    [CLIENTE]
  );

  const [pagosHoyVivos] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     WHERE pr.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NULL`,
    [CLIENTE, inicio, fin]
  );

  const [pagosHoyTodos] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.editado_por_admin_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     WHERE pr.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [CLIENTE, inicio, fin]
  );

  let gestiones = [];
  try {
    const [g] = await p.query(
      `SELECT id, prestamo_id, motivo, cobrador_id, fecha_gestion, deleted_at
       FROM Gestiones_No_Pago
       WHERE prestamo_id = ? AND fecha_gestion >= ? AND fecha_gestion < ?`,
      [pr.id, inicio, fin]
    );
    gestiones = g;
  } catch (_) {
    gestiones = [];
  }

  const query = (sql, params) => p.query(sql, params).then(([rows]) => rows);
  let visita = null;
  let resumen = null;
  try {
    const agenda = await buildAgendaCobrador(query, ACNER, HOY, { incluirGps: false });
    resumen = {
      pendiente: agenda.pendiente,
      cobrado: agenda.cobrado,
      no_pago: agenda.no_pago,
      total_visitas: (agenda.visitas || []).length,
    };
    visita = (agenda.visitas || []).find((v) => v.cliente_id === CLIENTE) || null;
    if (visita) {
      visita = {
        cliente_id: visita.cliente_id,
        nombre: visita.nombre_completo || visita.nombre,
        estado_visita: visita.estado_visita,
        toca_hoy: visita.toca_hoy,
        monto_programado: visita.monto_programado,
        tipo_visita: visita.tipo_visita,
        etiqueta: visita.etiqueta_visita,
      };
    }
  } catch (e) {
    visita = { error_agenda: e.message };
  }

  const tocaHoyNatural = debeSugerirCobroEnFecha(HOY, pr);

  const cuotaSug = montoVisitaHoy(pr.cuota_semanal_base, pr.dias_de_cobro, {
    periodicidad: pr.periodicidad,
    monto_total_pagar: pr.monto_total_pagar,
    plazo_semanas: pr.plazo_semanas,
    fecha_desembolso: pr.fecha_desembolso,
  });

  console.log(
    JSON.stringify(
      {
        hoy: HOY,
        cliente: CLIENTE,
        nombre: pr.nombre_completo,
        prestamo: {
          id: pr.id,
          estado: pr.estado,
          saldo: Number(pr.saldo_pendiente),
          cuota_semanal_base: Number(pr.cuota_semanal_base),
          dias: pr.dias_de_cobro,
          periodicidad: pr.periodicidad,
          monto_sugerido_visita: cuotaSug,
        },
        pagos_hoy_vivos: pagosHoyVivos,
        pagos_hoy_incl_borrados: pagosHoyTodos.map((x) => ({
          id: x.id.slice(0, 8),
          monto: Number(x.monto_pagado),
          borrado: !!x.deleted_at,
          editado_admin: x.editado_por_admin_at,
        })),
        gestiones_hoy: gestiones,
        toca_hoy_por_dia_cobro: tocaHoyNatural,
        resumen_agenda_accner: resumen,
        visita_en_agenda_accner: visita,
        como_debe_salir_telefono: {
          estado_esperado: pagosHoyVivos.length
            ? 'cobrado'
            : gestiones.some((x) => !x.deleted_at)
              ? 'no_pago'
              : tocaHoyNatural
                ? 'pendiente (toca hoy)'
                : 'puede salir fuera de día / no en lista natural',
          monto_a_cobrar: Math.min(cuotaSug, Number(pr.saldo_pendiente)),
          saldo: Number(pr.saldo_pendiente),
          nota:
            'El pago anulado no cuenta (deleted_at). Tras sync Accner debe poder cobrar de nuevo sobre el saldo actual.',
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
