/** Solo lectura: qué tienen en común CC-28, CC-234, CC-325 (casos Alvaro sync) */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

function nic(d) {
  if (!d) return null;
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const IDS = ['CC-28', 'CC-234', 'CC-325'];
const COB = 'COB-mq879qxc';

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [colsCli] = await p.query(`SHOW COLUMNS FROM Clientes`);
  const [colsPr] = await p.query(`SHOW COLUMNS FROM Prestamos`);
  console.log(
    'cols cliente relevantes:',
    colsCli.map((c) => c.Field).filter((n) => /dia|ruta|barrio|zona|cobro|grupo|orden|frecuencia|modal/i.test(n))
  );
  console.log(
    'cols prestamo relevantes:',
    colsPr.map((c) => c.Field).filter((n) => /modal|tipo|tasa|plazo|cuota|frec|dia|agenda/i.test(n))
  );

  const clientes = {};
  for (const id of IDS) {
    const [[cli]] = await p.query(
      `SELECT c.*, u.nombre_completo AS cobrador_nombre
       FROM Clientes c
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.id = ?`,
      [id]
    );
    clientes[id] = cli;

    const [prestamos] = await p.query(
      `SELECT * FROM Prestamos WHERE cliente_id = ? ORDER BY fecha_desembolso DESC`,
      [id]
    );
    const activo = prestamos.find((x) => String(x.estado).toLowerCase() === 'activo' && !x.deleted_at);

    let pagos = [];
    if (activo) {
      const [rows] = await p.query(
        `SELECT id, monto_pagado, fecha_pago, deleted_at, tipo_cobro, cobrador_id, registrado_por_admin
         FROM Pagos WHERE prestamo_id = ? ORDER BY fecha_pago DESC`,
        [activo.id]
      );
      pagos = rows;
    }

    const [recientes] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.tipo_cobro
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       WHERE pr.cliente_id = ? AND pg.fecha_pago >= '2026-10-01'
       ORDER BY pg.fecha_pago DESC`,
      [id]
    );

    const suma = pagos.filter((x) => !x.deleted_at).reduce((s, x) => s + Number(x.monto_pagado), 0);

    console.log(`\n======== ${id} ========`);
    console.log({
      nombre: cli?.nombre_completo,
      cobrador: cli?.cobrador_nombre,
      cobrador_id: cli?.cobrador_id,
      es_alvaro: cli?.cobrador_id === COB,
      direccion: cli?.direccion,
      telefono: cli?.telefono,
      prestamo_activo: activo
        ? {
            id: activo.id,
            saldo: Number(activo.saldo_pendiente),
            total: Number(activo.monto_total_pagar),
            cuota: Number(activo.cuota_semanal_base),
            monto_desembolsado: Number(activo.monto_desembolsado ?? activo.monto_prestamo ?? 0),
            plazo: activo.plazo_semanas ?? activo.plazo,
            tasa: activo.tasa_interes ?? activo.tasa,
            modalidad: activo.modalidad_pago ?? activo.modalidad ?? activo.frecuencia_pago,
            tipo: activo.tipo_credito ?? activo.tipo,
            desembolso: nic(activo.fecha_desembolso),
          }
        : null,
      n_pagos_activo: pagos.filter((x) => !x.deleted_at).length,
      suma_pagos: suma,
      pagos_oct: recientes.map((r) => ({
        ref: String(r.id).slice(0, 8).toUpperCase(),
        monto: Number(r.monto_pagado),
        fecha: nic(r.fecha_pago),
        tipo: r.tipo_cobro,
        estado: r.deleted_at ? 'ANULADO' : 'ACTIVO',
      })),
      pago_hoy_en_nube: recientes.some(
        (r) => !r.deleted_at && nic(r.fecha_pago)?.startsWith('26/10/2026')
      ),
    });
  }

  // Campos iguales / distintos entre los 3 clientes
  console.log('\n=== COMPARACION CLIENTES (campos no-identidad) ===');
  const base = clientes['CC-28'] || {};
  const skip = new Set([
    'id',
    'nombre_completo',
    'cedula',
    'telefono',
    'direccion',
    'created_at',
    'updated_at',
    'foto_url',
    'notas',
    'cobrador_nombre',
    'latitud',
    'longitud',
  ]);
  const iguales = [];
  const difieren = [];
  for (const k of Object.keys(base)) {
    if (skip.has(k)) continue;
    const vals = IDS.map((id) => {
      const v = clientes[id]?.[k];
      return v == null ? null : String(v);
    });
    if (vals.every((v) => v === vals[0])) iguales.push({ campo: k, valor: vals[0] });
    else
      difieren.push({
        campo: k,
        'CC-28': vals[0],
        'CC-234': vals[1],
        'CC-325': vals[2],
      });
  }
  console.log('iguales:', iguales);
  console.log('difieren:', difieren);

  // Prestamos activos side by side
  console.log('\n=== COMPARACION PRESTAMOS ACTIVOS ===');
  const snaps = {};
  for (const id of IDS) {
    const [[pr]] = await p.query(
      `SELECT * FROM Prestamos WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (!pr) {
      snaps[id] = null;
      continue;
    }
    const skipPr = /^(id|cliente_id|saldo|monto_|fecha_|updated|created|deleted|nota|obs|garant)/i;
    const snap = {};
    for (const [k, v] of Object.entries(pr)) {
      if (skipPr.test(k)) continue;
      snap[k] = v;
    }
    snap._saldo = Number(pr.saldo_pendiente);
    snap._total = Number(pr.monto_total_pagar);
    snap._cuota = Number(pr.cuota_semanal_base);
    snap._desembolso = nic(pr.fecha_desembolso);
    snaps[id] = snap;
    console.log(id, snap);
  }

  // Campos préstamo iguales
  const prKeys = Object.keys(snaps['CC-28'] || {});
  const prIgual = [];
  const prDiff = [];
  for (const k of prKeys) {
    if (k.startsWith('_')) continue;
    const vals = IDS.map((id) => {
      const v = snaps[id]?.[k];
      return v == null ? null : String(v);
    });
    if (vals.every((v) => v === vals[0])) prIgual.push({ campo: k, valor: vals[0] });
    else prDiff.push({ campo: k, vals: Object.fromEntries(IDS.map((id, i) => [id, vals[i]])) });
  }
  console.log('\nprestamo campos iguales:', prIgual);
  console.log('prestamo campos difieren:', prDiff);

  // Cobros Alvaro hoy
  const [hoy] = await p.query(
    `SELECT c.id AS cliente_id, pg.monto_pagado, pg.tipo_cobro,
            pr.cuota_semanal_base
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = ?
       AND pg.fecha_pago >= '2026-10-26' AND pg.fecha_pago < '2026-10-27'
       AND (pg.deleted_at IS NULL OR pg.deleted_at = '')`,
    [COB]
  );
  let pers = 0;
  let cuota = 0;
  for (const r of hoy) {
    if (Math.abs(Number(r.monto_pagado) - Number(r.cuota_semanal_base)) > 0.05) pers++;
    else cuota++;
  }
  console.log('\n=== ALVARO HOY EN NUBE ===', {
    total: hoy.length,
    monto_igual_cuota: cuota,
    monto_distinto_cuota: pers,
    incluye_casos: hoy.filter((x) => IDS.includes(x.cliente_id)).map((x) => x.cliente_id),
  });

  // ¿Pago de C$500 hoy en algún lado para estos clientes?
  const [busqueda500] = await p.query(
    `SELECT pg.id, c.id AS cliente_id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE c.id IN (?)
       AND pg.fecha_pago >= '2026-10-26' AND pg.fecha_pago < '2026-10-27'`,
    [IDS]
  );
  console.log('\n=== CUALQUIER PAGO HOY DE LOS 3 EN NUBE ===');
  console.log(busqueda500.length ? busqueda500 : '(ninguno — los 3 sin cobro de hoy en nube)');

  // Anulados recientes estos clientes
  const [anul] = await p.query(
    `SELECT c.id AS cliente_id, pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE c.id IN (?) AND pg.deleted_at IS NOT NULL AND pg.fecha_pago >= '2026-09-01'`,
    [IDS]
  );
  console.log('\n=== ANULADOS DESDE SEP ===', anul.length ? anul : '(ninguno)');

  // Prórrogas si existe tabla
  for (const id of IDS) {
    const [[pr]] = await p.query(
      `SELECT id FROM Prestamos WHERE cliente_id = ? AND estado='Activo' AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (!pr) continue;
    try {
      const [rows] = await p.query(
        `SELECT id, prestamo_id, dias, fecha_prorroga, created_at FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY created_at DESC LIMIT 3`,
        [pr.id]
      );
      console.log(`prorrogas ${id}:`, rows);
    } catch (e) {
      console.log(`prorrogas ${id}: (tabla/cols no disponibles: ${e.code})`);
    }
  }

  // Resumen montos típicos: ¿cuota no redonda / personalizado frecuente?
  console.log('\n=== RESUMEN COMUN ===');
  console.log({
    mismos_cobrador: IDS.every((id) => clientes[id]?.cobrador_id === COB),
    todos_con_activo: IDS.every((id) => !!snaps[id]),
    cuotas: Object.fromEntries(IDS.map((id) => [id, snaps[id]?._cuota])),
    saldos: Object.fromEntries(IDS.map((id) => [id, snaps[id]?._saldo])),
    sin_pago_hoy_nube: true,
  });

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
