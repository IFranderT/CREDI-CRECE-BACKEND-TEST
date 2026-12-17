require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

const CASOS = [
  {
    cliente: 'CC-217',
    nombre: 'BELKIS',
    nuevoOk: '084edde7-b161-4cd4-be48-f53f659fdd2b',
    nuevoDup: '3bd0cef6-ccd3-4054-90b1-8840cdcbfe72',
    ant: '50127cca-c775-4eed-8520-bc4e3c4b4345',
  },
  {
    cliente: 'CC-24',
    nombre: 'MERY',
    nuevoOk: '5ff1ec91-0dda-47f5-9877-7c7c2d67ccc1',
    nuevoDup: '5a7f71ef-b820-4657-80b0-6064d9f1cf9d',
    ant: '50b1d5c7-dfb6-4864-9c69-a0d5784a0ab4',
  },
  {
    cliente: 'CC-31',
    nombre: 'MARIO',
    nuevoOk: '856e5b92-a767-4373-a692-1abdd83dc48d',
    nuevoDup: '7f0607e5-29e3-41cd-a485-a8b3be16314c',
    ant: 'de808e3c-2582-45ab-acd4-8c10a26ebc03',
  },
];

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

  const out = [];
  for (const c of CASOS) {
    const [[cli]] = await p.query(
      `SELECT id, nombre_completo, cedula, telefono, cobrador_id,
              (SELECT nombre_completo FROM Usuarios WHERE id = Clientes.cobrador_id) AS cobrador
       FROM Clientes WHERE id = ?`,
      [c.cliente]
    );

    const loadPr = async (id) => {
      const [rows] = await p.query(
        `SELECT id, estado, deleted_at, saldo_pendiente, monto_desembolsado, monto_total_pagar,
                cuota_semanal_base, plazo_semanas, tasa_interes_aplicada, fecha_desembolso,
                dias_de_cobro, periodicidad, numero_recibo_fisico, renovacion_previa_id,
                cobrador_registro_id, cobrador_entrega_id,
                (SELECT nombre_completo FROM Usuarios WHERE id = Prestamos.cobrador_registro_id) AS registrado_por,
                (SELECT nombre_completo FROM Usuarios WHERE id = Prestamos.cobrador_entrega_id) AS entrega_por
         FROM Prestamos WHERE id = ?`,
        [id]
      );
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        estado: r.estado,
        deleted_at: r.deleted_at,
        saldo: Number(r.saldo_pendiente),
        desembolso: Number(r.monto_desembolsado),
        total: Number(r.monto_total_pagar),
        cuota: Number(r.cuota_semanal_base),
        plazo: r.plazo_semanas,
        tasa: Number(r.tasa_interes_aplicada),
        fecha_desembolso: r.fecha_desembolso,
        dias: r.dias_de_cobro,
        periodicidad: r.periodicidad,
        recibo: r.numero_recibo_fisico,
        renovacion_previa_id: r.renovacion_previa_id,
        registrado_por: r.registrado_por,
        entrega_por: r.entrega_por,
      };
    };

    const [logs] = await p.query(
      `SELECT id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso, efectivo_entregar,
              monto_total_a_pagar, cuota_semanal, tasa_aplicada, base_nominal, plazo_semanas,
              fecha_renovacion, cobrador_opero_id, cobrador_entrega_id, deleted_at
       FROM Renovaciones_Log WHERE prestamo_anterior_id = ? ORDER BY fecha_renovacion`,
      [c.ant]
    );

    const [pagos] = await p.query(
      `SELECT id, monto_pagado, fecha_pago, tipo_cobro, deleted_at, cobrador_id, operador_id
       FROM Pagos WHERE prestamo_id = ? ORDER BY fecha_pago`,
      [c.ant]
    );

    const [todosNuevos] = await p.query(
      `SELECT id, estado, deleted_at, saldo_pendiente, monto_desembolsado, monto_total_pagar,
              cuota_semanal_base, numero_recibo_fisico
       FROM Prestamos WHERE renovacion_previa_id = ? ORDER BY fecha_desembolso, id`,
      [c.ant]
    );

    out.push({
      etiqueta: c.nombre,
      cliente: cli,
      prestamo_anterior: await loadPr(c.ant),
      credito_valido: await loadPr(c.nuevoOk),
      credito_dup_fantasma: await loadPr(c.nuevoDup),
      todos_nuevos_vinculados: todosNuevos.map((n) => ({
        id: n.id,
        estado: n.estado,
        deleted: !!n.deleted_at,
        saldo: Number(n.saldo_pendiente),
        desembolso: Number(n.monto_desembolsado),
        total: Number(n.monto_total_pagar),
        cuota: Number(n.cuota_semanal_base),
        recibo: n.numero_recibo_fisico,
        es_valido: n.id === c.nuevoOk,
        es_dup: n.id === c.nuevoDup,
      })),
      logs: logs.map((l) => ({
        id: l.id,
        nuevo: l.prestamo_nuevo_id,
        saldo_ant: Number(l.saldo_pendiente_anterior),
        desembolso: Number(l.nuevo_desembolso),
        efectivo: Number(l.efectivo_entregar),
        total: Number(l.monto_total_a_pagar),
        cuota: Number(l.cuota_semanal),
        tasa: Number(l.tasa_aplicada),
        plazo: l.plazo_semanas,
        hora: horaNic(l.fecha_renovacion),
        deleted: !!l.deleted_at,
      })),
      pagos_saldo_anterior: pagos.map((pg) => ({
        id: pg.id,
        monto: Number(pg.monto_pagado),
        tipo: pg.tipo_cobro,
        hora: horaNic(pg.fecha_pago),
        borrado: !!pg.deleted_at,
      })),
    });
  }

  console.log(JSON.stringify(out, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
