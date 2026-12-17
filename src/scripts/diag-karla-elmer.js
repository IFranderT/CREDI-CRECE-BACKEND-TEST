require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { montoVisitaHoy } = require('../utils/diasCobro');

async function main() {
  const nombres = ['%Karla%Griselda%', '%Elmer%Cristina%'];
  for (const pat of nombres) {
    const rows = await query(
      `SELECT c.id, c.nombre_completo, c.cobrador_id,
              p.id AS prestamo_id, p.saldo_pendiente, p.cuota_semanal_base, p.monto_total_pagar,
              p.plazo_semanas, p.dias_de_cobro, p.fecha_desembolso, p.estado
       FROM Clientes c
       JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
       WHERE c.nombre_completo LIKE ? AND p.estado = 'Activo'
       ORDER BY p.fecha_desembolso DESC LIMIT 3`,
      [pat]
    );
    console.log('\n===', pat, '===');
    for (const r of rows) {
      const visita = montoVisitaHoy(r.cuota_semanal_base, r.dias_de_cobro);
      console.log(JSON.stringify({ ...r, visita_hoy: visita }, null, 2));
      const cuotas = await query(
        `SELECT id, fecha_programada, monto_programado, monto_pagado, estado
         FROM Cuotas_Calendario
         WHERE prestamo_id = ? AND deleted_at IS NULL
           AND estado IN ('Programada','Parcial')
         ORDER BY fecha_programada ASC LIMIT 8`,
        [r.prestamo_id]
      );
      console.log('Cuotas pendientes:', cuotas.length);
      cuotas.forEach((c) =>
        console.log(
          `  ${c.fecha_programada} | prog=${c.monto_programado} | pag=${c.monto_pagado} | ${c.estado} | id=${c.id.slice(0, 8)}`
        )
      );
      const [dup] = await query(
        `SELECT COUNT(*) n FROM Cuotas_Calendario
         WHERE prestamo_id = ? AND deleted_at IS NULL AND estado IN ('Programada','Parcial')`,
        [r.prestamo_id]
      );
      console.log('Total cuotas pendientes:', dup.n);
    }
  }

  const cob = await query(`SELECT id FROM Usuarios WHERE email='cobrador2' LIMIT 1`);
  if (cob[0]) {
    const ag = await buildAgendaCobrador(query, cob[0].id);
    const hit = ag.agenda.filter(
      (a) => /karla.*griselda|elmer.*cristina/i.test(a.nombre_completo || '')
    );
    console.log('\n=== Agenda cobrador2 ===');
    hit.forEach((a) =>
      console.log(
        `${a.nombre_completo} | monto=${a.monto_programado} | saldo=${a.saldo_pendiente} | cuota_id=${String(a.cuota_id).slice(0, 12)}`
      )
    );
  }
}

main().finally(() => pool.end());
