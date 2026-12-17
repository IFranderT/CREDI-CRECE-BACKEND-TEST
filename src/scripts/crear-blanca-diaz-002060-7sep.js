/**
 * Cliente nuevo · Blanca Isabel Diaz Rodriguez · recibo 002060
 * 7-sep-2026 · C$ 3,500 · 10% global · 6 sem · Lun+Jue · Cobrador 1 (Vielka)
 * Sin cédula en recibo → SINDOC-{codigo}
 *
 *   node src/scripts/crear-blanca-diaz-002060-7sep.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { nextClienteId } = require('../utils/clienteId');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { codigoSinDocumento } = require('../utils/cedulaNic');

const RECIBO = '002060';
const FECHA = '2026-09-07 12:00:00';
const MONTO = 3500;
const PLAZO = 6;
const PCT_GLOBAL = 0.1; // escrito en el recibo (no 15% de 6 sem @10%/mes)
const DIAS = ['LUNES', 'JUEVES'];
const COB1 = 'COB-mq879bqw';
const ADMIN = 'USER-ADMIN-1';

const CLIENTE = {
  nombre_completo: 'BLANCA ISABEL DIAZ RODRIGUEZ',
  primer_nombre: 'BLANCA',
  segundo_nombre: 'ISABEL',
  primer_apellido: 'DIAZ',
  segundo_apellido: 'RODRIGUEZ',
  telefono: null,
  direccion: null,
  actividad_economica: null,
};

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const yaRecibo = await query(
    `SELECT id, cliente_id, estado FROM Prestamos
     WHERE numero_recibo_fisico IN (?, ?) AND deleted_at IS NULL LIMIT 1`,
    [RECIBO, '102060']
  );
  if (yaRecibo.length) {
    console.log(JSON.stringify({ ok: true, motivo: 'recibo_ya_existe', data: yaRecibo[0] }, null, 2));
    await pool.end();
    return;
  }

  const yaNombre = await query(
    `SELECT id, nombre_completo, cedula FROM Clientes
     WHERE deleted_at IS NULL
       AND (nombre_completo LIKE ? OR nombre_completo LIKE ?)
     LIMIT 1`,
    ['%BLANCA%ISABEL%DIAZ%RODRIGUEZ%', '%BIANCA%DIAZ%RODRIGUEZ%']
  );
  if (yaNombre.length) {
    console.log(JSON.stringify({ ok: false, motivo: 'cliente_ya_existe', data: yaNombre[0] }, null, 2));
    await pool.end();
    return;
  }

  const total = money(MONTO * (1 + PCT_GLOBAL));
  const cuotaSemanal = money(total / PLAZO);
  const cuotaPorDia = money(cuotaSemanal / DIAS.length);
  const SALDO_ESPERADO = total;

  const cob1 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`, [COB1]);
  if (!cob1.length) throw new Error('Cobrador 1 no encontrado');

  const conn = await getConnection();
  const prestamoId = uuidv4();
  let codigo;
  let cedulaSinDoc;
  try {
    await conn.beginTransaction();
    codigo = await nextClienteId(conn);
    const [taken] = await conn.execute('SELECT id FROM Clientes WHERE id = ?', [codigo]);
    if (taken.length) codigo = await nextClienteId(conn);
    cedulaSinDoc = codigoSinDocumento(codigo);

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
        cedulaSinDoc,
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
        PCT_GLOBAL,
        cuotaSemanal,
        total,
        total,
        DIAS.length,
        JSON.stringify(DIAS),
        FECHA,
        RECIBO,
        ADMIN,
        COB1,
      ]
    );

    await sincronizarRutaClienteAsignado(codigo, COB1, cob1[0].nombre_completo, conn);
    await bumpCarteraVersion(conn, [COB1]);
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

  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: row.id,
        cliente: row.nombre_completo,
        cedula: row.cedula,
        nota_cedula: 'Sin cédula en recibo; se usó SINDOC',
        telefono: row.telefono,
        cobrador: row.cobrador,
        recibo: row.numero_recibo_fisico,
        fecha_desembolso: row.fecha_desembolso,
        monto: money(row.monto_desembolsado),
        tasa_pct: money(Number(row.tasa_interes_aplicada) * 100),
        plazo: Number(row.plazo_semanas),
        total: money(row.monto_total_pagar),
        cuota_semanal: money(row.cuota_semanal_base),
        cuota_por_visita: cuotaPorDia,
        saldo: money(row.saldo_pendiente),
        dias: row.dias_de_cobro,
        prestamo_id: row.prestamo_id,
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
  } catch {
    /* */
  }
  process.exit(1);
});
