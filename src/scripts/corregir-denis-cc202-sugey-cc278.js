/**
 * Corrección códigos:
 *   - Denis Samuel Espinoza (recibo 001986) → debe ser CC-202 (estaba mal en CC-278)
 *   - Sugey Milagro Barreda (recibo 001984, 13-ago) → CC-278
 *
 * Seguro: CC-202 libre; CC-278 solo 1 préstamo Denis sin pagos.
 *
 *   node src/scripts/corregir-denis-cc202-sugey-cc278.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { validarCedula } = require('../utils/cedulaNic');

const COB1 = 'COB-mq879bqw'; // Vielka
const COB2 = 'COB-mq879qxc'; // Cobrador 2
const ADMIN = 'USER-ADMIN-1';

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  // --- Prechecks ---
  const denis = await query(
    `SELECT * FROM Clientes WHERE id = 'CC-278' AND deleted_at IS NULL LIMIT 1`
  );
  if (!denis.length) throw new Error('CC-278 no existe');
  if (!/DENIS SAMUEL ESPINOZA/i.test(denis[0].nombre_completo)) {
    throw new Error(`CC-278 no es Denis: ${denis[0].nombre_completo}`);
  }

  const cc202 = await query(`SELECT id FROM Clientes WHERE id = 'CC-202'`);
  if (cc202.length) throw new Error('CC-202 ya existe; abortar');

  const prestDenis = await query(
    `SELECT * FROM Prestamos WHERE cliente_id = 'CC-278' AND deleted_at IS NULL`
  );
  if (prestDenis.length !== 1) throw new Error(`CC-278 tiene ${prestDenis.length} préstamos; esperado 1`);
  if (prestDenis[0].numero_recibo_fisico !== '001986') {
    throw new Error(`Recibo Denis esperado 001986, got ${prestDenis[0].numero_recibo_fisico}`);
  }
  const pagos = await query(
    `SELECT COUNT(*) AS n FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestDenis[0].id]
  );
  if (Number(pagos[0].n) > 0) throw new Error('Denis ya tiene pagos; revisar a mano');

  const ya984 = await query(
    `SELECT id FROM Prestamos WHERE numero_recibo_fisico = '001984' AND deleted_at IS NULL`
  );
  if (ya984.length) throw new Error('Recibo 001984 ya existe');

  const yaSugey = await query(
    `SELECT id, nombre_completo FROM Clientes
     WHERE deleted_at IS NULL
       AND (nombre_completo LIKE '%SUGEY%BARREDA%'
            OR REPLACE(REPLACE(IFNULL(cedula,''),'-',''),' ','') LIKE '%1612912760008M%')`
  );
  if (yaSugey.length) throw new Error(`Sugey ya existe: ${yaSugey[0].id}`);

  const valCedSugey = validarCedula('1612912760008M');
  if (!valCedSugey.ok) throw new Error(valCedSugey.error);

  // Sugey: 15% = 6 sem exactas @ 10%/mes → sin prórroga
  const MONTO = 5000;
  const PLAZO = 6;
  const TASA_MENSUAL = 0.1;
  const DIAS = ['LUNES']; // archivo sin días; ajustable después
  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.15) > 0.001) {
    throw new Error(`tasa ${calc.tasaInteresAplicada} != 0.15`);
  }
  if (Math.abs(calc.montoTotalPagar - 5750) > 0.5) {
    throw new Error(`total ${calc.montoTotalPagar} != 5750`);
  }

  const cob1 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ?`, [COB1]);
  const cob2 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ?`, [COB2]);
  if (!cob1.length || !cob2.length) throw new Error('Cobradores no encontrados');

  const d = denis[0];
  const conn = await getConnection();
  const sugeyPrestamoId = uuidv4();

  try {
    await conn.beginTransaction();

    // 1) Liberar cédula de Denis en CC-278 (unique) y crear CC-202
    await conn.execute(
      `UPDATE Clientes SET cedula = ?, is_synced = 1, updated_at = NOW() WHERE id = 'CC-278'`,
      [`${d.cedula}__TMP_MOVE`]
    );

    await conn.execute(
      `INSERT INTO Clientes (
        id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
        nombre_completo, cedula, documento_tipo, telefono, direccion, actividad_economica,
        cobrador_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        'CC-202',
        d.primer_nombre || 'DENIS',
        d.segundo_nombre || 'SAMUEL',
        d.primer_apellido || 'ESPINOZA',
        d.segundo_apellido || 'GONZALES',
        d.nombre_completo,
        d.cedula,
        d.documento_tipo || 'nacional',
        d.telefono,
        d.direccion,
        d.actividad_economica,
        COB2,
      ]
    );

    // 2) Mover préstamo 001986 de CC-278 → CC-202
    await conn.execute(`UPDATE Prestamos SET cliente_id = 'CC-202', updated_at = NOW() WHERE id = ?`, [
      prestDenis[0].id,
    ]);

    // 3) Reutilizar fila CC-278 → datos de Sugey
    await conn.execute(
      `UPDATE Clientes SET
         primer_nombre = ?,
         segundo_nombre = ?,
         primer_apellido = ?,
         segundo_apellido = ?,
         nombre_completo = ?,
         cedula = ?,
         documento_tipo = 'nacional',
         telefono = ?,
         direccion = ?,
         actividad_economica = ?,
         cobrador_id = ?,
         is_synced = 1,
         updated_at = NOW(),
         deleted_at = NULL
       WHERE id = 'CC-278'`,
      [
        'SUGEY',
        'MILAGRO',
        'BARREDA',
        'DORMUS',
        'SUGEY MILAGRO BARREDA DORMUS',
        valCedSugey.cedula,
        '57570543',
        'Mercado Alfredo Lazo · Tramo de verduras',
        'Venta de Verduras',
        COB1,
      ]
    );

    // 4) Préstamo Sugey recibo 001984 · 13 ago · 15% · 6 sem
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, 'CC-278', ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, '001984', ?, ?, 1)`,
      [
        sugeyPrestamoId,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal || 1,
        JSON.stringify(DIAS),
        '2026-08-13 18:00:00',
        ADMIN,
        COB1,
      ]
    );

    await sincronizarRutaClienteAsignado('CC-202', COB2, cob2[0].nombre_completo, conn);
    await sincronizarRutaClienteAsignado('CC-278', COB1, cob1[0].nombre_completo, conn);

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

  await bumpCarteraVersion(null, [COB1, COB2]);

  const ver = await query(
    `SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.telefono, c.direccion,
            u.nombre_completo AS cobrador,
            p.numero_recibo_fisico AS recibo,
            ROUND(p.monto_desembolsado,2) AS monto,
            ROUND(p.saldo_pendiente,2) AS saldo,
            ROUND(p.tasa_interes_aplicada,4) AS tasa,
            p.plazo_semanas,
            DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso,'+00:00','-06:00'),'%Y-%m-%d') AS fecha,
            p.dias_de_cobro, p.estado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id IN ('CC-202','CC-278')
     ORDER BY c.id`
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        resumen: ver,
        notas: [
          'Denis movido CC-278 → CC-202 (recibo 001986 intacto)',
          'Sugey creada CC-278 recibo 001984 · 5000 · 15% · 6 sem · saldo 5750',
          'Días Sugey puestos LUNES (archivo vacío); se pueden cambiar',
        ],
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
