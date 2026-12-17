require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query } = require('../config/db');
const { debeSugerirCobroEnFecha } = require('../utils/diasCobro');
const { hoyISO } = require('../utils/zonaHoraria');
const { rangoDiaLocal } = require('../utils/fechasSql');

const cobradorId = process.argv[2] || 'COB-mq879qxc';
const hoy = process.argv[3] || hoyISO();

(async () => {
  const { inicio: diaIni, fin: diaFin } = rangoDiaLocal(hoy);
  console.log('Cobrador:', cobradorId, '| Fecha:', hoy);

  const clientes = await query(
    `SELECT DISTINCT c.id, c.cobrador_id, rc.orden_visita
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ?`,
    [cobradorId, cobradorId]
  );
  console.log('Clientes en ruta (cobrador_id match):', clientes.length);

  const clientesSoloRuta = await query(
    `SELECT DISTINCT c.id, c.cobrador_id
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL`,
    [cobradorId]
  );
  console.log('Clientes en ruta (sin filtro cobrador_id):', clientesSoloRuta.length);

  const mismatch = clientesSoloRuta.filter(
    (c) => !clientes.some((x) => x.id === c.id)
  );
  console.log('En ruta pero cobrador_id distinto:', mismatch.length);

  const ph = clientes.map((c) => c.id);
  if (!ph.length) process.exit(0);
  const ph2 = ph.map(() => '?').join(',');

  const activos = await query(
    `SELECT p.id, p.cliente_id, p.dias_de_cobro, p.fecha_desembolso, p.estado
     FROM Prestamos p
     WHERE p.cliente_id IN (${ph2}) AND p.estado = 'Activo' AND p.deleted_at IS NULL`,
    ph
  );
  const activoPorCliente = new Map();
  for (const p of activos) {
    if (!activoPorCliente.has(p.cliente_id)) activoPorCliente.set(p.cliente_id, p);
  }
  let sugeridos = 0;
  for (const p of activoPorCliente.values()) {
    if (debeSugerirCobroEnFecha(hoy, p)) sugeridos++;
  }
  console.log('Clientes con prestamo activo:', activoPorCliente.size);
  console.log('Sugeridos cobro hoy:', sugeridos);

  const pagos = await query(
    `SELECT pg.prestamo_id, p.cliente_id
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NULL
       AND p.cliente_id IN (${ph2})`,
    [diaIni, diaFin, ...ph]
  );
  console.log('Pagos hoy en ruta:', pagos.length);

  const gestiones = await query(
    `SELECT g.prestamo_id FROM Gestiones_No_Pago g
     INNER JOIN Prestamos p ON g.prestamo_id = p.id
     WHERE g.fecha_gestion >= ? AND g.fecha_gestion < ?
       AND g.deleted_at IS NULL AND g.cobrador_id = ?
       AND p.cliente_id IN (${ph2})`,
    [diaIni, diaFin, cobradorId, ...ph]
  );
  console.log('Gestiones hoy:', gestiones.length);

  console.log('Agenda esperada (pend+sugeridos + cobros + gestiones):', sugeridos + pagos.length + gestiones.length);

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
