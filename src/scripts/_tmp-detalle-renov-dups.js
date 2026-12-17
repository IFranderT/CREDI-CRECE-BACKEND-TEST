require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-19';
const ACNER = 'COB-mq879bqw';
const PREFS = ['4be262fc', '23f9cd26', 'b556a6f8', '8a825abb', '89844e1e', '01dd09f6'];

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
  const { inicio, fin } = rangoDiaLocal(HOY);

  const likeSql = PREFS.map(() => 'pg.id LIKE ?').join(' OR ');
  const [pagosAdmin] = await p.query(
    `SELECT pg.prestamo_id, c.nombre_completo AS cliente
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (
         ${likeSql}
         OR LOWER(c.nombre_completo) LIKE '%belkis%'
         OR LOWER(c.nombre_completo) LIKE '%mery%'
         OR LOWER(c.nombre_completo) LIKE '%mario%'
       )
       AND (
         LOWER(COALESCE(pg.tipo_cobro,'')) = 'renovacion'
         OR pg.registrado_por_admin = 1
       )
     ORDER BY c.nombre_completo, pg.fecha_pago`,
    [ACNER, inicio, fin, ...PREFS.map((x) => `${x}%`)]
  );

  const prestamoIds = [...new Set(pagosAdmin.map((x) => x.prestamo_id))];
  const out = [];

  for (const pid of prestamoIds) {
    const [antRows] = await p.query(
      `SELECT pr.*, c.nombre_completo AS cliente, c.cedula, c.telefono,
              c.cobrador_id AS cliente_cobrador_id,
              uc.nombre_completo AS cobrador_cliente
       FROM Prestamos pr
       JOIN Clientes c ON c.id = pr.cliente_id
       LEFT JOIN Usuarios uc ON uc.id = c.cobrador_id
       WHERE pr.id = ?`,
      [pid]
    );
    const ant = antRows[0];
    if (!ant) continue;

    const [logs] = await p.query(
      `SELECT rl.*, uo.nombre_completo AS operador_nombre, ro.nombre AS rol_operador,
              ue.nombre_completo AS entrega_nombre
       FROM Renovaciones_Log rl
       LEFT JOIN Usuarios uo ON uo.id = rl.cobrador_opero_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       LEFT JOIN Usuarios ue ON ue.id = rl.cobrador_entrega_id
       WHERE rl.prestamo_anterior_id = ?
       ORDER BY rl.fecha_renovacion`,
      [pid]
    );

    const [nuevos] = await p.query(
      `SELECT pr.*,
              ureg.nombre_completo AS registrado_por,
              uent.nombre_completo AS entrega_por
       FROM Prestamos pr
       LEFT JOIN Usuarios ureg ON ureg.id = pr.cobrador_registro_id
       LEFT JOIN Usuarios uent ON uent.id = pr.cobrador_entrega_id
       WHERE pr.renovacion_previa_id = ?
       ORDER BY pr.fecha_desembolso, pr.updated_at, pr.id`,
      [pid]
    );

    const [pagosPr] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
              pg.cobrador_id, pg.operador_id, pg.deleted_at, pg.updated_at,
              uo.nombre_completo AS operador, ro.nombre AS rol_operador,
              uc.nombre_completo AS cobrador_caja
       FROM Pagos pg
       LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
       WHERE pg.prestamo_id = ?
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       ORDER BY pg.fecha_pago`,
      [pid, inicio, fin]
    );

    out.push({
      cliente: {
        id: ant.cliente_id,
        nombre: ant.cliente,
        cedula: ant.cedula,
        telefono: ant.telefono,
        cobrador_asignado: ant.cobrador_cliente,
        cobrador_id: ant.cliente_cobrador_id,
      },
      prestamo_anterior: {
        id: ant.id,
        estado: ant.estado,
        saldo_pendiente: Number(ant.saldo_pendiente),
        monto_desembolsado: Number(ant.monto_desembolsado),
        monto_total_pagar: Number(ant.monto_total_pagar),
        cuota: Number(ant.cuota_semanal_base),
        plazo_semanas: ant.plazo_semanas,
        tasa: Number(ant.tasa_interes_aplicada),
        fecha_desembolso: ant.fecha_desembolso,
        dias_de_cobro: ant.dias_de_cobro,
        periodicidad: ant.periodicidad,
        deleted_at: ant.deleted_at,
      },
      renovaciones_log: logs.map((l) => ({
        id: l.id,
        prestamo_nuevo_id: l.prestamo_nuevo_id,
        saldo_pendiente_anterior: Number(l.saldo_pendiente_anterior),
        nuevo_desembolso: Number(l.nuevo_desembolso),
        efectivo_entregar: Number(l.efectivo_entregar),
        monto_total_a_pagar: l.monto_total_a_pagar != null ? Number(l.monto_total_a_pagar) : null,
        cuota_semanal: l.cuota_semanal != null ? Number(l.cuota_semanal) : null,
        tasa_aplicada: l.tasa_aplicada != null ? Number(l.tasa_aplicada) : null,
        base_nominal: l.base_nominal != null ? Number(l.base_nominal) : null,
        plazo_semanas: l.plazo_semanas,
        fecha_renovacion: l.fecha_renovacion,
        hora_nicaragua: horaNic(l.fecha_renovacion),
        operador_id: l.cobrador_opero_id,
        operador: l.operador_nombre,
        rol: l.rol_operador,
        cobrador_entrega_id: l.cobrador_entrega_id,
        entrega: l.entrega_nombre,
      })),
      creditos_nuevos: nuevos.map((n) => ({
        id: n.id,
        estado: n.estado,
        deleted_at: n.deleted_at,
        monto_desembolsado: Number(n.monto_desembolsado),
        monto_total_pagar: Number(n.monto_total_pagar),
        saldo_pendiente: Number(n.saldo_pendiente),
        cuota: Number(n.cuota_semanal_base),
        plazo_semanas: n.plazo_semanas,
        tasa: Number(n.tasa_interes_aplicada),
        fecha_desembolso: n.fecha_desembolso,
        numero_recibo_fisico: n.numero_recibo_fisico,
        dias_de_cobro: n.dias_de_cobro,
        periodicidad: n.periodicidad,
        registrado_por: n.registrado_por,
        cobrador_registro_id: n.cobrador_registro_id,
        entrega_por: n.entrega_por,
        cobrador_entrega_id: n.cobrador_entrega_id,
        updated_at: n.updated_at,
        hora_updated_nic: horaNic(n.updated_at),
      })),
      pagos_saldo_hoy: pagosPr.map((pg) => ({
        id: pg.id,
        monto: Number(pg.monto_pagado),
        tipo: pg.tipo_cobro,
        fecha_pago: pg.fecha_pago,
        hora_nicaragua: horaNic(pg.fecha_pago),
        registrado_por_admin: Number(pg.registrado_por_admin),
        operador: pg.operador,
        rol: pg.rol_operador,
        cobrador_caja: pg.cobrador_caja,
        borrado: !!pg.deleted_at,
        deleted_at: pg.deleted_at,
        updated_at: pg.updated_at,
      })),
    });
  }

  console.log(JSON.stringify({ fecha: HOY, casos: out.length, detalle: out }, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
