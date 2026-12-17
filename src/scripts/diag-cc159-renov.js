require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { toFechaISO } = require('../utils/zonaHoraria');

(async () => {
  const cliente = (
    await query(
      `SELECT id, nombre_completo, cedula FROM Clientes WHERE id='CC-159' AND deleted_at IS NULL`
    )
  )[0];
  console.log('CLIENTE', cliente);

  const prestamos = await query(
    `SELECT id, estado, monto_desembolsado, monto_total_pagar, saldo_pendiente, cuota_semanal_base,
            plazo_semanas, tasa_interes_aplicada, dias_de_cobro, periodicidad,
            fecha_desembolso, numero_recibo_fisico, renovacion_previa_id
     FROM Prestamos
     WHERE cliente_id='CC-159' AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC`
  );

  console.log('\nPRESTAMOS', prestamos.length);
  for (const p of prestamos) {
    console.log({
      id: p.id,
      estado: p.estado,
      desembolso: toFechaISO(p.fecha_desembolso),
      monto_desembolsado: Number(p.monto_desembolsado),
      monto_total_pagar: Number(p.monto_total_pagar),
      saldo: Number(p.saldo_pendiente),
      cuota: Number(p.cuota_semanal_base),
      plazo: p.plazo_semanas,
      tasa: p.tasa_interes_aplicada,
      dias: p.dias_de_cobro,
      recibo: p.numero_recibo_fisico,
      renovacion_previa_id: p.renovacion_previa_id,
    });
  }

  const activo = prestamos.find((p) => String(p.estado).toLowerCase() === 'activo') || prestamos[0];
  if (!activo) {
    await pool.end();
    return;
  }

  console.log('\n=== ACTIVO ===', activo.id);
  console.log('Es renovacion?', !!activo.renovacion_previa_id);

  if (activo.renovacion_previa_id) {
    const prev = (
      await query(
        `SELECT id, estado, monto_desembolsado, monto_total_pagar, saldo_pendiente,
                fecha_desembolso, numero_recibo_fisico, cliente_id
         FROM Prestamos WHERE id=?`,
        [activo.renovacion_previa_id]
      )
    )[0];
    console.log('PREVIO', prev && {
      id: prev.id,
      estado: prev.estado,
      desembolso: toFechaISO(prev.fecha_desembolso),
      monto_desembolsado: Number(prev.monto_desembolsado),
      monto_total: Number(prev.monto_total_pagar),
      saldo_actual: Number(prev.saldo_pendiente),
      recibo: prev.numero_recibo_fisico,
      cliente_id: prev.cliente_id,
    });
  }

  const logs = await query(
    `SELECT * FROM Renovaciones_Log
     WHERE prestamo_nuevo_id = ? OR prestamo_anterior_id = ? OR prestamo_nuevo_id IN (
       SELECT id FROM Prestamos WHERE cliente_id='CC-159'
     )
     ORDER BY fecha_renovacion DESC`,
    [activo.id, activo.renovacion_previa_id || '__none__']
  );
  console.log('\nRENOVACIONES_LOG count', logs.length);
  for (const l of logs) {
    console.log({
      id: l.id,
      prestamo_anterior_id: l.prestamo_anterior_id,
      prestamo_nuevo_id: l.prestamo_nuevo_id,
      saldo_pendiente_anterior: l.saldo_pendiente_anterior != null ? Number(l.saldo_pendiente_anterior) : null,
      nuevo_desembolso: l.nuevo_desembolso != null ? Number(l.nuevo_desembolso) : null,
      base_nominal: l.base_nominal != null ? Number(l.base_nominal) : null,
      tasa_aplicada: l.tasa_aplicada,
      monto_total_a_pagar: l.monto_total_a_pagar != null ? Number(l.monto_total_a_pagar) : null,
      cuota_semanal: l.cuota_semanal != null ? Number(l.cuota_semanal) : null,
      plazo_semanas: l.plazo_semanas,
      efectivo_entregar: l.efectivo_entregar != null ? Number(l.efectivo_entregar) : null,
      fecha_renovacion: l.fecha_renovacion,
      cobrador_opero_id: l.cobrador_opero_id,
      cobrador_entrega_id: l.cobrador_entrega_id,
    });
  }

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
