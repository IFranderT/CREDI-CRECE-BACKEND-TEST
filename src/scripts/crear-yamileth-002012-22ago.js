/**
 * Cliente nuevo · Yamileth Hernandez Davila · recibo 002012
 * 22-ago-2026 · C$ 6,000 · 15% · 6 sem base + 1 prórroga · Sábado · Cobrador 2
 * Tortillería · Barrio Villa Esperanza
 *
 *   node src/scripts/crear-yamileth-002012-22ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { nextClienteId } = require('../utils/clienteId');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { codigoSinDocumento } = require('../utils/cedulaNic');

const RECIBO = '002012';
const FECHA = '2026-08-22 12:00:00';
const MONTO = 6000;
const TASA_MENSUAL = 0.1;
const PLAZO_BASE = 6;
const PRORROGA = 1;
const PCT_GLOBAL = 0.15;
const DIAS = ['SABADO'];
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';
const SALDO_ESPERADO = 6900;

const CLIENTE = {
  nombre_completo: 'YAMILETH HERNANDEZ DAVILA',
  primer_nombre: 'YAMILETH',
  segundo_nombre: null,
  primer_apellido: 'HERNANDEZ',
  segundo_apellido: 'DAVILA',
  telefono: null,
  direccion: 'Barrio Villa Esperanza, Estelí',
  actividad_economica: 'Tortillería',
};

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const yaRecibo = await query(
    `SELECT id, cliente_id, estado FROM Prestamos
     WHERE numero_recibo_fisico = ? AND deleted_at IS NULL LIMIT 1`,
    [RECIBO]
  );
  if (yaRecibo.length) {
    console.log('Ya existe recibo', RECIBO, yaRecibo[0]);
    await pool.end();
    return;
  }

  const yaNombre = await query(
    `SELECT id, nombre_completo FROM Clientes
     WHERE deleted_at IS NULL
       AND nombre_completo LIKE '%YAMILETH%HERNANDEZ%DAVILA%'
     LIMIT 1`
  );
  if (yaNombre.length) {
    console.log('Ya existe cliente', yaNombre[0]);
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, DIAS, TASA_MENSUAL);
  const totalEsp = money(MONTO * (1 + PCT_GLOBAL));
  if (Math.abs(calc.montoTotalPagar - totalEsp) > 0.5) {
    throw new Error(`total calc ${calc.montoTotalPagar} != ${totalEsp}`);
  }
  if (Math.abs(calc.tasaInteresAplicada - PCT_GLOBAL) > 0.001) {
    throw new Error(`tasa calc ${calc.tasaInteresAplicada} != ${PCT_GLOBAL}`);
  }

  const cob2 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`, [COB2]);
  if (!cob2.length) throw new Error('Cobrador 2 no encontrado');

  const conn = await getConnection();
  const prestamoId = uuidv4();
  let codigo;
  try {
    await conn.beginTransaction();
    codigo = await nextClienteId(conn);
    const [taken] = await conn.execute('SELECT id FROM Clientes WHERE id = ?', [codigo]);
    if (taken.length) codigo = await nextClienteId(conn);

    const cedula = codigoSinDocumento(codigo);

    await conn.execute(
      `INSERT INTO Clientes (
        id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
        nombre_completo, cedula, documento_tipo, telefono, direccion, actividad_economica,
        cobrador_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'nacional', ?, ?, ?, ?, 1)`,
      [
        codigo,
        CLIENTE.primer_nombre,
        CLIENTE.segundo_nombre,
        CLIENTE.primer_apellido,
        CLIENTE.segundo_apellido,
        CLIENTE.nombre_completo,
        cedula,
        CLIENTE.telefono,
        CLIENTE.direccion,
        CLIENTE.actividad_economica,
        COB2,
      ]
    );

    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, ?, ?, ?, 1)`,
      [
        prestamoId,
        codigo,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal || 1,
        JSON.stringify(DIAS),
        FECHA,
        RECIBO,
        ADMIN,
        COB2,
      ]
    );

    await aplicarProrrogaEnNube(conn, {
      prestamo_id: prestamoId,
      semanas_extra: PRORROGA,
      comentario: `Nuevo · recibo ${RECIBO} Yamileth · ${FECHA.slice(0, 10)} · ${PLAZO_BASE}+${PRORROGA} sem @15% · Sábado · Cobrador 2 · Tortillería Villa Esperanza`,
      operador_id: ADMIN,
    });

    await sincronizarRutaClienteAsignado(codigo, COB2, cob2[0].nombre_completo, conn);
    await conn.commit();
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
  }

  try {
    await bumpCarteraVersion(null, [COB2]);
  } catch (e) {
    console.warn('bump omitido', e.message);
  }

  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.direccion, c.actividad_economica,
            u.nombre_completo AS cobrador,
            p.id AS prestamo_id, p.numero_recibo_fisico, p.monto_desembolsado, p.plazo_semanas,
            p.tasa_interes_aplicada, p.cuota_semanal_base, p.monto_total_pagar,
            p.saldo_pendiente, p.dias_de_cobro, p.estado, p.fecha_desembolso,
            COALESCE((
              SELECT SUM(h.semanas_extra) FROM Historial_Prorrogas h
              WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
            ), 0) AS prorroga
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [codigo]
  );

  const row = ver[0];
  if (!row || Math.abs(money(row.saldo_pendiente) - SALDO_ESPERADO) > 1) {
    throw new Error(`saldo final ${row?.saldo_pendiente} != ${SALDO_ESPERADO}`);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: row.id,
        cliente: row.nombre_completo,
        cedula: row.cedula,
        direccion: row.direccion,
        actividad: row.actividad_economica,
        cobrador: row.cobrador,
        recibo: row.numero_recibo_fisico,
        fecha_desembolso: row.fecha_desembolso,
        monto: money(row.monto_desembolsado),
        tasa_pct: money(Number(row.tasa_interes_aplicada) * 100),
        plazo_base: PLAZO_BASE,
        prorroga: Number(row.prorroga),
        plazo_total: Number(row.plazo_semanas),
        total: money(row.monto_total_pagar),
        cuota: money(row.cuota_semanal_base),
        saldo: money(row.saldo_pendiente),
        dias: row.dias_de_cobro,
        prestamo_id: row.prestamo_id,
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
