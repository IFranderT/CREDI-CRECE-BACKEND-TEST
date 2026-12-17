/**
 * Indira Xiomara Altamirano Arana · CC-56
 * Desembolso omitido del 13-ago-2026 (cliente ya existía, préstamo anterior Pagado).
 *
 * Datos archivo Saldos 19082026 No 56 + ajuste plazo:
 *   C$ 11,000 · 20% global · 8 sem base + 1 prórroga · Viernes · Cobrador 2
 *   Total 13,200 · cuota 1,650 · saldo inicial 13,200
 *
 *   node src/scripts/crear-indira-cc56-13ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CODIGO = 'CC-56';
const FECHA = '2026-08-13 18:00:00'; // mediodía Nicaragua
const MONTO = 11000;
const TASA_MENSUAL = 0.1;
const PLAZO_BASE = 8;
const PRORROGA = 1;
const PCT_GLOBAL = 0.2;
const DIAS = ['VIERNES'];
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';
const SALDO_ESPERADO = 13200;

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const cliRows = await query(
    `SELECT c.*, u.nombre_completo AS cobrador
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ? AND c.deleted_at IS NULL LIMIT 1`,
    [CODIGO]
  );
  if (!cliRows.length) throw new Error(`${CODIGO} no existe`);
  const cli = cliRows[0];

  const activo = await query(
    `SELECT id, estado, saldo_pendiente FROM Prestamos
     WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL LIMIT 1`,
    [CODIGO]
  );
  if (activo.length) {
    console.log('Ya tiene crédito activo', activo[0]);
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
  try {
    await conn.beginTransaction();

    // Asegurar cobrador 2 (como en el archivo)
    if (cli.cobrador_id !== COB2) {
      await conn.execute(`UPDATE Clientes SET cobrador_id = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`, [
        COB2,
        CODIGO,
      ]);
    }

    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, NULL, ?, ?, 1)`,
      [
        prestamoId,
        CODIGO,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal || 1,
        JSON.stringify(DIAS),
        FECHA,
        ADMIN,
        COB2,
      ]
    );

    await aplicarProrrogaEnNube(conn, {
      prestamo_id: prestamoId,
      semanas_extra: PRORROGA,
      comentario: `Desembolso ${FECHA} omitido: CC-56 Indira · ${PLAZO_BASE} sem base @20% + ${PRORROGA} prórroga (papel 9 sem). Viernes · Cobrador 2.`,
      operador_id: ADMIN,
    });

    await sincronizarRutaClienteAsignado(CODIGO, COB2, cob2[0].nombre_completo, conn);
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
    `SELECT c.id, c.nombre_completo, c.cedula, c.telefono, c.direccion,
            c.actividad_economica, u.nombre_completo AS cobrador,
            p.id AS prestamo_id, p.numero_recibo_fisico, p.monto_desembolsado,
            p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
            p.monto_total_pagar, p.saldo_pendiente, p.dias_de_cobro, p.periodicidad,
            DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso,'+00:00','-06:00'),'%Y-%m-%d') AS fecha_desembolso,
            p.estado,
            COALESCE((
              SELECT SUM(h.semanas_extra) FROM Historial_Prorrogas h
              WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
            ), 0) AS prorroga
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [CODIGO]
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
        fecha_desembolso: row.fecha_desembolso,
        monto: money(row.monto_desembolsado),
        tasa_pct: money(Number(row.tasa_interes_aplicada) * 100),
        plazo_base: PLAZO_BASE,
        prorroga: Number(row.prorroga),
        plazo_total: Number(row.plazo_semanas),
        cuota: money(row.cuota_semanal_base),
        total: money(row.monto_total_pagar),
        saldo: money(row.saldo_pendiente),
        dias: row.dias_de_cobro,
        cobrador: row.cobrador,
        prestamo_id: row.prestamo_id,
        recibo: row.numero_recibo_fisico,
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
