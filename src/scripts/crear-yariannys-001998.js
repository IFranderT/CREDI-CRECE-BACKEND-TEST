/**
 * Cliente nuevo + desembolso 001998
 * Yariannys Garcia Camejo · cubana · 17 ago 2026
 * C$ 10 000 · 30% · 12 sem base + 1 prórroga · días 5 y 20
 *
 *   node src/scripts/crear-yariannys-001998.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { nextClienteId } = require('../utils/clienteId');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { validarCedula } = require('../utils/cedulaNic');

const RECIBO = '001998';
const FECHA = '2026-08-17';
const MONTO = 10000;
const TASA_MENSUAL = 0.1;
const PLAZO_BASE = 12;
const PRORROGA = 1;
const DIAS = [5, 20];
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';

const CLIENTE = {
  nombre_completo: 'YARIANNYS GARCIA CAMEJO',
  primer_nombre: 'YARIANNYS',
  segundo_nombre: null,
  primer_apellido: 'GARCIA',
  segundo_apellido: 'CAMEJO',
  cedula: '940111232775',
  documento_tipo: 'extranjero',
  telefono: '+5352529460',
  direccion: 'De Super del Hogar 2 c oeste, 75 vrs sur, Estelí',
  actividad_economica: 'Mesera',
};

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
       AND (nombre_completo LIKE '%YARIANNYS%CAMEJO%' OR cedula = ? OR telefono = ?)
     LIMIT 1`,
    [CLIENTE.cedula, CLIENTE.telefono]
  );
  if (yaNombre.length) {
    console.log('Ya existe cliente', yaNombre[0]);
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, DIAS, TASA_MENSUAL, {
    tipo_frecuencia: 'DIAS_MES',
  });
  const totalEsp = Number((MONTO * 1.3).toFixed(2));
  if (Math.abs(calc.montoTotalPagar - totalEsp) > 0.5) {
    throw new Error(`total calc ${calc.montoTotalPagar} != ${totalEsp}`);
  }

  const valCed = validarCedula(CLIENTE.cedula, { tipo: 'extranjero' });
  if (!valCed.ok) throw new Error(valCed.error);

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

    await conn.execute(
      `INSERT INTO Clientes (
        id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
        nombre_completo, cedula, documento_tipo, telefono, direccion, actividad_economica,
        cobrador_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        codigo,
        CLIENTE.primer_nombre,
        CLIENTE.segundo_nombre,
        CLIENTE.primer_apellido,
        CLIENTE.segundo_apellido,
        CLIENTE.nombre_completo,
        valCed.cedula,
        CLIENTE.documento_tipo,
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
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIAS_MES', 'Activo', ?, ?, ?, ?, 1)`,
      [
        prestamoId,
        codigo,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal,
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
      comentario: `Recibo ${RECIBO}: 12 semanas base por 30% + 1 semana prórroga. Cubana, mesera, cobros 5 y 20.`,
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

  await bumpCarteraVersion(null, COB2);

  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.documento_tipo, c.telefono, c.direccion,
            c.actividad_economica, u.nombre_completo AS cobrador,
            p.numero_recibo_fisico, p.monto_desembolsado, p.plazo_semanas,
            p.tasa_interes_aplicada, p.cuota_semanal_base, p.monto_total_pagar,
            p.saldo_pendiente, p.dias_de_cobro, p.periodicidad, p.fecha_desembolso, p.estado,
            (SELECT semanas_extra FROM Historial_Prorrogas h
             WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL LIMIT 1) AS prorroga
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [codigo]
  );
  console.log(JSON.stringify({ ok: true, ...ver[0], cuota_visita: calc.cuotaPorDiaDeCobro }, null, 2));
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
