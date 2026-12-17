/**
 * Cliente nuevo · Santos Antonio Gonzalez Tórrez /2 · recibo 002043
 * 3-sep-2026 · C$ 4,000 · 25% · 10 sem · Lunes · Cobrador 1 (Vielka)
 * Misma persona que CC-268, registro separado con /2.
 *
 *   node src/scripts/crear-santos-gonzalez-slash2-002043-3sep.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { nextClienteId } = require('../utils/clienteId');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { validarCedula } = require('../utils/cedulaNic');

const RECIBO = '002043';
const FECHA = '2026-09-03 12:00:00';
const MONTO = 4000;
const TASA_MENSUAL = 0.1; // 25% global en 10 sem
const PLAZO = 10;
const PCT_GLOBAL = 0.25;
const DIAS = ['LUNES'];
const COB1 = 'COB-mq879bqw';
const ADMIN = 'USER-ADMIN-1';
const SALDO_ESPERADO = 5000;

const CLIENTE = {
  nombre_completo: 'SANTOS ANTONIO GONZALEZ TÓRREZ /2',
  primer_nombre: 'SANTOS',
  segundo_nombre: 'ANTONIO',
  primer_apellido: 'GONZALEZ',
  segundo_apellido: 'TÓRREZ',
  cedula: '242-020903-1000S/2',
  telefono: '57837481',
  direccion: 'Comarca El dorado',
  actividad_economica: 'Chefer',
};

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const yaRecibo = await query(
    `SELECT id, cliente_id, estado FROM Prestamos
     WHERE numero_recibo_fisico IN (?, ?) AND deleted_at IS NULL LIMIT 1`,
    [RECIBO, '102043']
  );
  if (yaRecibo.length) {
    console.log(JSON.stringify({ ok: true, motivo: 'recibo_ya_existe', data: yaRecibo[0] }, null, 2));
    await pool.end();
    return;
  }

  const valCed = validarCedula(CLIENTE.cedula, { tipo: 'nacional', requerido: true });
  if (!valCed.ok) throw new Error(valCed.error);

  const yaNombre = await query(
    `SELECT id, nombre_completo, cedula FROM Clientes
     WHERE deleted_at IS NULL
       AND (cedula = ? OR nombre_completo LIKE ?)
     LIMIT 1`,
    [valCed.cedula, '%SANTOS%ANTONIO%GONZALEZ%TORR%/2%']
  );
  if (yaNombre.length) {
    console.log(JSON.stringify({ ok: false, motivo: 'cliente_ya_existe', data: yaNombre[0] }, null, 2));
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  const totalEsp = money(MONTO * (1 + PCT_GLOBAL));
  if (Math.abs(calc.montoTotalPagar - totalEsp) > 0.5) {
    throw new Error(`total calc ${calc.montoTotalPagar} != ${totalEsp}`);
  }
  if (Math.abs(calc.tasaInteresAplicada - PCT_GLOBAL) > 0.001) {
    throw new Error(`tasa calc ${calc.tasaInteresAplicada} != ${PCT_GLOBAL}`);
  }

  const cob1 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`, [COB1]);
  if (!cob1.length) throw new Error('Cobrador 1 no encontrado');

  const conn = await getConnection();
  const prestamoId = uuidv4();
  let codigo;
  try {
    await conn.beginTransaction();
    codigo = await nextClienteId(conn);
    const [taken] = await conn.execute('SELECT id FROM Clientes WHERE id = ?', [codigo]);
    if (taken.length) codigo = await nextClienteId(conn);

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
        valCed.cedula,
        CLIENTE.telefono,
        CLIENTE.direccion,
        CLIENTE.actividad_economica,
        COB1,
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
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal || 1,
        JSON.stringify(DIAS),
        FECHA,
        RECIBO,
        ADMIN,
        COB1,
      ]
    );

    await sincronizarRutaClienteAsignado(codigo, COB1, cob1[0].nombre_completo, conn);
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
    await bumpCarteraVersion(null, [COB1]);
  } catch (e) {
    console.warn('bump omitido', e.message);
  }

  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.telefono, c.direccion, c.actividad_economica,
            u.nombre_completo AS cobrador,
            p.id AS prestamo_id, p.numero_recibo_fisico, p.monto_desembolsado, p.plazo_semanas,
            p.tasa_interes_aplicada, p.cuota_semanal_base, p.monto_total_pagar,
            p.saldo_pendiente, p.dias_de_cobro, p.estado, p.fecha_desembolso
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

  const linea1 = await query(
    `SELECT c.id, c.nombre_completo, ROUND(p.saldo_pendiente,2) saldo
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     WHERE c.id = 'CC-268'`
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: row.id,
        cliente: row.nombre_completo,
        cedula: row.cedula,
        telefono: row.telefono,
        direccion: row.direccion,
        actividad: row.actividad_economica,
        cobrador: row.cobrador,
        recibo: row.numero_recibo_fisico,
        fecha_desembolso: row.fecha_desembolso,
        monto: money(row.monto_desembolsado),
        tasa_pct: money(Number(row.tasa_interes_aplicada) * 100),
        plazo: Number(row.plazo_semanas),
        total: money(row.monto_total_pagar),
        cuota: money(row.cuota_semanal_base),
        saldo: money(row.saldo_pendiente),
        dias: row.dias_de_cobro,
        prestamo_id: row.prestamo_id,
        linea_1_intacta: linea1[0] || null,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});
