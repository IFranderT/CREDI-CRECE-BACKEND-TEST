require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');

const HOY = '2026-10-19';
const ACNER = 'COB-mq879bqw';

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const query = async (sql, params = []) => {
    const [rows] = await pool.query(sql, params);
    return rows;
  };
  const { inicio, fin } = rangoDiaLocal(HOY);

  // 1) Pagos con cobrador_id = Accner (caja / teléfono)
  const pagosCaja = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
            pg.operador_id, p.cliente_id, c.nombre_completo, c.cobrador_id AS cliente_de
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [ACNER, inicio, fin]
  );

  // 2) Pagos en clientes de la cartera de Accner (cualquier cobrador)
  const pagosCartera = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.cobrador_id, pg.registrado_por_admin,
            pg.operador_id, p.cliente_id, c.nombre_completo, u.nombre_completo AS quien_cobro
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND c.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [ACNER, inicio, fin]
  );

  const sum = (arr) => arr.reduce((s, x) => s + Number(x.monto_pagado || 0), 0);

  const soloCaja = pagosCaja;
  const enCarteraNoCaja = pagosCartera.filter((p) => p.cobrador_id !== ACNER);
  const adminEnCaja = pagosCaja.filter((p) => Number(p.registrado_por_admin) === 1);
  const liquidados = pagosCaja.filter(
    (p) => String(p.tipo_cobro || '').toLowerCase() === 'liquidacion'
  );

  // Cierre
  const [cierre] = await query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, deleted_at
     FROM Cierre_Caja WHERE cobrador_id = ? AND DATE(fecha_cierre) = ? AND deleted_at IS NULL`,
    [ACNER, HOY]
  );

  const agenda = await buildAgendaCobrador(query, ACNER, HOY, { incluirGps: false });

  // Diferencia: qué pagos están en cartera/agenda monto pero no en caja Accner
  const idsCaja = new Set(pagosCaja.map((p) => p.id));
  const extraCartera = pagosCartera.filter((p) => !idsCaja.has(p.id));

  console.log(
    JSON.stringify(
      {
        telefono_esperado: { monto: 41280, abonos: 28 },
        cumplimiento_ui: { monto: 54080, cobrados: 31 },
        caja_cerrada_ui: { monto: 41280, trans: 28 },
        pagos_cobrador_id_accner: {
          n: soloCaja.length,
          tot: sum(soloCaja),
          admin: adminEnCaja.length,
          liq: liquidados.length,
          tot_liq: sum(liquidados),
        },
        pagos_cartera_accner: {
          n: pagosCartera.length,
          tot: sum(pagosCartera),
          de_otro_cobrador: {
            n: enCarteraNoCaja.length,
            tot: sum(enCarteraNoCaja),
            sample: enCarteraNoCaja.slice(0, 15).map((p) => ({
              quien: p.quien_cobro,
              cliente: p.nombre_completo,
              monto: p.monto_pagado,
              tipo: p.tipo_cobro,
              admin: p.registrado_por_admin,
            })),
          },
          extra_vs_caja: {
            n: extraCartera.length,
            tot: sum(extraCartera),
            list: extraCartera.map((p) => ({
              quien: p.quien_cobro,
              cliente: p.nombre_completo,
              monto: Number(p.monto_pagado),
              tipo: p.tipo_cobro,
              admin: Number(p.registrado_por_admin),
              id: p.id.slice(0, 8),
            })),
          },
        },
        cierre_nube: cierre[0] || null,
        agenda_resumen: {
          monto_cobrado: agenda.resumen?.monto_cobrado,
          cobros_registrados: agenda.resumen?.cobros_registrados,
          cobrado: agenda.resumen?.cobrado,
          liquidado: agenda.resumen?.liquidado,
          no_pago: agenda.resumen?.no_pago,
          pendiente: agenda.resumen?.pendiente,
          visitadas: agenda.resumen?.visitadas,
          total: agenda.resumen?.total_visitas,
        },
        diff_54080_menos_41280: 54080 - 41280,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
