/**
 * Análisis profundo Alvaro: patrones de cobro hoy vs histórico,
 * fuera_dia/personalizado, y clientes reportados como "desaparecidos".
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const COB = 'COB-mq879qxc';
const HOY = '2026-10-26';
const CASOS = ['CC-28', 'CC-234', 'CC-325', 'CC-86'];

function nic(d) {
  if (!d) return null;
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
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

  // Cartera Alvaro: activos
  const [[cartera]] = await p.query(
    `SELECT COUNT(*) AS n FROM Clientes WHERE cobrador_id = ? AND deleted_at IS NULL`,
    [COB]
  );
  const [[activos]] = await p.query(
    `SELECT COUNT(*) AS n FROM Prestamos pr
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE c.cobrador_id = ? AND pr.estado='Activo' AND pr.deleted_at IS NULL`,
    [COB]
  );

  // Agenda teórica hoy: por dias_de_cobro
  const [diaRows] = await p.query(
    `SELECT c.id, c.nombre_completo, pr.dias_de_cobro, pr.cuota_semanal_base, pr.saldo_pendiente
     FROM Prestamos pr
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE c.cobrador_id = ? AND pr.estado='Activo' AND pr.deleted_at IS NULL`,
    [COB]
  );
  const diaSemana = new Date().toLocaleDateString('es-NI', {
    timeZone: 'America/Managua',
    weekday: 'long',
  });
  // map Lunes.. 
  const mapDia = {
    lunes: 'LUNES',
    martes: 'MARTES',
    miércoles: 'MIERCOLES',
    miercoles: 'MIERCOLES',
    jueves: 'JUEVES',
    viernes: 'VIERNES',
    sábado: 'SABADO',
    sabado: 'SABADO',
    domingo: 'DOMINGO',
  };
  const hoyKey = mapDia[String(diaSemana).toLowerCase()] || 'LUNES';
  let tocaHoy = 0;
  for (const r of diaRows) {
    let dias = r.dias_de_cobro;
    if (typeof dias === 'string') {
      try {
        dias = JSON.parse(dias);
      } catch {
        dias = [dias];
      }
    }
    if (Array.isArray(dias) && dias.map(String).includes(hoyKey)) tocaHoy += 1;
  }

  const [pagosHoy] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
            pg.cobrador_id, pg.operador_id, pg.deleted_at,
            c.id AS cliente_id, c.nombre_completo,
            pr.cuota_semanal_base, pr.dias_de_cobro, pr.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [COB, inicio, fin]
  );

  const activosHoy = pagosHoy.filter((x) => !x.deleted_at);
  const anuladosHoy = pagosHoy.filter((x) => x.deleted_at);

  let fueraDia = 0;
  let personalizado = 0;
  let cuotaExacta = 0;
  let admin = 0;
  for (const r of activosHoy) {
    if (Number(r.registrado_por_admin) === 1) admin += 1;
    const t = String(r.tipo_cobro || '').toLowerCase();
    if (t === 'fuera_dia') fueraDia += 1;
    else if (t === 'personalizado') personalizado += 1;
    else if (Math.abs(Number(r.monto_pagado) - Number(r.cuota_semanal_base)) < 0.05) cuotaExacta += 1;
    else personalizado += 1;
  }

  console.log('=== RESUMEN ALVARO HOY ===');
  console.log({
    dia_semana_ni: diaSemana,
    hoyKey,
    clientes_cartera: cartera.n,
    prestamos_activos: activos.n,
    estim_tocan_hoy: tocaHoy,
    cobros_activos_nube: activosHoy.length,
    cobros_anulados_nube: anuladosHoy.length,
    monto_activos: activosHoy.reduce((s, x) => s + Number(x.monto_pagado), 0),
    tipificacion: { fueraDia, personalizado, cuotaExacta, admin },
  });

  // Clientes que TOCAN hoy sin cobro en nube
  const cobradosIds = new Set(activosHoy.map((x) => x.cliente_id));
  const sinCobroTocaHoy = [];
  for (const r of diaRows) {
    let dias = r.dias_de_cobro;
    if (typeof dias === 'string') {
      try {
        dias = JSON.parse(dias);
      } catch {
        dias = [dias];
      }
    }
    const toca = Array.isArray(dias) && dias.map(String).includes(hoyKey);
    if (toca && !cobradosIds.has(r.id)) {
      sinCobroTocaHoy.push({
        id: r.id,
        nombre: r.nombre_completo,
        cuota: Number(r.cuota_semanal_base),
        saldo: Number(r.saldo_pendiente),
      });
    }
  }
  console.log('\n=== TOCAN HOY SIN COBRO EN NUBE (muestra) ===', {
    n: sinCobroTocaHoy.length,
    sample: sinCobroTocaHoy.slice(0, 25),
  });

  // Casos reportados
  console.log('\n=== CASOS REPORTADOS ===');
  for (const id of CASOS) {
    const [ph] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.deleted_at, pg.registrado_por_admin
       FROM Pagos pg JOIN Prestamos pr ON pr.id = pg.prestamo_id
       WHERE pr.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
      [id, inicio, fin]
    );
    const [[pr]] = await p.query(
      `SELECT id, saldo_pendiente, cuota_semanal_base, dias_de_cobro FROM Prestamos
       WHERE cliente_id = ? AND estado='Activo' AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    let dias = pr?.dias_de_cobro;
    if (typeof dias === 'string') {
      try {
        dias = JSON.parse(dias);
      } catch {
        /* */
      }
    }
    console.log({
      cliente: id,
      dia_cobro: dias,
      toca_hoy: Array.isArray(dias) && dias.includes(hoyKey),
      saldo: pr ? Number(pr.saldo_pendiente) : null,
      cuota: pr ? Number(pr.cuota_semanal_base) : null,
      pagos_hoy: ph.map((x) => ({
        ref: String(x.id).slice(0, 8),
        monto: Number(x.monto_pagado),
        hora: nic(x.fecha_pago),
        tipo: x.tipo_cobro,
        estado: x.deleted_at ? 'ANULADO' : 'ACTIVO',
        admin: Number(x.registrado_por_admin),
      })),
    });
  }

  // Distribución horaria cobros hoy
  const porHora = {};
  for (const r of activosHoy) {
    const h = nic(r.fecha_pago)?.split(', ')[1]?.slice(0, 5) || '?';
    porHora[h] = (porHora[h] || 0) + 1;
  }
  console.log('\n=== HORAS DE COBRO (nube) ===', porHora);

  // últimos 7 días: ratio fuera_dia / personalizado
  const [semana] = await p.query(
    `SELECT DATE(CONVERT_TZ(pg.fecha_pago,'+00:00','-06:00')) AS dia,
            COUNT(*) AS n,
            SUM(CASE WHEN pg.tipo_cobro='fuera_dia' THEN 1 ELSE 0 END) AS fuera,
            SUM(CASE WHEN pg.tipo_cobro='personalizado' THEN 1 ELSE 0 END) AS pers,
            SUM(pg.monto_pagado) AS monto
     FROM Pagos pg
     WHERE pg.cobrador_id = ? AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= '2026-10-19' AND pg.fecha_pago < ?
     GROUP BY dia ORDER BY dia`,
    [COB, fin]
  );
  console.log('\n=== ULTIMA SEMANA ===');
  for (const r of semana) {
    console.log({
      dia: r.dia,
      n: Number(r.n),
      fuera: Number(r.fuera),
      pers: Number(r.pers),
      monto: Number(r.monto),
    });
  }

  // Cierre hoy?
  const [cierre] = await p.query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, deleted_at
     FROM Cierre_Caja WHERE cobrador_id = ? AND DATE(fecha_cierre) = ?`,
    [COB, HOY]
  );
  console.log('\n=== CIERRE HOY ===', cierre.length ? cierre : '(abierto / sin cierre)');

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
