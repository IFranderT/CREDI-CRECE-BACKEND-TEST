require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');
const { diaCobroHoy } = require('../utils/diasCobro');

const cobradorId = process.argv[2] || 'COB-mq879bqw';
const hoy = process.argv[3] || hoyISO();

(async () => {
  const { inicio: diaIni, fin: diaFin } = rangoDiaLocal(hoy);
  console.log('Fecha:', hoy, '| Dia:', diaCobroHoy(), '| Cobrador:', cobradorId);

  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.cobrador_id, pg.operador_id,
            p.estado, p.saldo_pendiente, p.cliente_id
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NULL
       AND (pg.cobrador_id = ? OR pg.operador_id = ?)`,
    [diaIni, diaFin, cobradorId, cobradorId]
  );

  console.log('\nPagos hoy:', pagos.length);
  for (const p of pagos) {
    const esLiq = p.estado === 'Pagado' || Number(p.saldo_pendiente || 0) <= 0;
    console.log(
      '-',
      p.cliente_id,
      '| prestamo',
      p.prestamo_id,
      '|',
      esLiq ? 'LIQ' : 'COB',
      '| estado',
      p.estado,
      '| saldo',
      p.saldo_pendiente,
      '| monto',
      p.monto_pagado
    );
  }

  const rutas = await query(
    `SELECT id FROM Rutas WHERE cobrador_id = ? AND activa = 1 AND deleted_at IS NULL`,
    [cobradorId]
  );
  const rutaIds = rutas.map((r) => r.id);
  if (!rutaIds.length) {
    console.log('\nSin rutas activas');
    process.exit(0);
  }
  const ph = rutaIds.map(() => '?').join(',');
  const clientes = await query(
    `SELECT DISTINCT c.id, c.nombre_completo
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ?`,
    [cobradorId, cobradorId]
  );
  const clienteIds = clientes.map((c) => c.id);
  const ph2 = clienteIds.map(() => '?').join(',');
  const pagosRuta = await query(
    `SELECT pg.id, pg.prestamo_id, p.estado, p.saldo_pendiente, p.cliente_id
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NULL
       AND p.cliente_id IN (${ph2})`,
    [diaIni, diaFin, ...clienteIds]
  );
  console.log('\nPagos en clientes de ruta (pagos_hoy backend):', pagosRuta.length);
  for (const p of pagosRuta) {
    const esLiq = p.estado === 'Pagado' || Number(p.saldo_pendiente || 0) <= 0;
    console.log('-', p.cliente_id, esLiq ? 'LIQ' : 'COB', p.prestamo_id);
  }

  const recientes = await query(
    `SELECT pg.id, pg.fecha_pago, pg.cobrador_id, pg.monto_pagado, p.estado, p.saldo_pendiente, p.id AS prestamo_id
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     WHERE pg.deleted_at IS NULL AND p.estado = 'Pagado'
     ORDER BY pg.fecha_pago DESC
     LIMIT 10`
  );
  console.log('\nUltimos 10 pagos con prestamo Pagado:');
  for (const r of recientes) {
    console.log('-', r.fecha_pago, r.cobrador_id, r.monto_pagado, r.prestamo_id, 'saldo', r.saldo_pendiente);
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
