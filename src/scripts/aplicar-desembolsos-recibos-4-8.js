/**
 * Desembolsos nuevos (crédito a cliente existente) desde recibos 4/8/2026.
 *
 *  Nº 001956 · MARINA BLANDON ZAMORA (CC-32) · C$ 10 000 · 7 sem · 15%
 *  Nº 001955 · MARIA DE LOS ANGELES COREA ZAPATA (CC-115) · C$ 22 000 · 6 sem · 10%
 *
 * Regla: 10%/mes (4 sem) = paquete; semanas extra → Historial_Prorrogas (interés congelado).
 * No es renovación de sistema (arrastre): créditos previos liquidados el 4/8.
 *
 *   CONFIRM_APLICAR_DESEM_4_8=yes node src/scripts/aplicar-desembolsos-recibos-4-8.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const OUT = path.join(__dirname, '../../../Aplicacion_desembolsos_recibos_4-8-26.xlsx');
const APPLY = process.env.CONFIRM_APLICAR_DESEM_4_8 === 'yes';
const FECHA = '2026-08-04';
const TASA_MENSUAL = 0.1;

const money = (n) => Number(Number(n).toFixed(2));

/**
 * tasa_paquete del recibo (0.15 / 0.10) + plazo total del recibo
 * → plazo_producto (semanas de interés) + prórroga residual
 */
function planProducto({ monto, plazoTotal, tasaPaquete }) {
  const tasa = Number(tasaPaquete);
  const total = money(monto * (1 + tasa));
  // semanas de producto: (tasa/0.10)*4  — 15% → 6, 10% → 4
  const plazoBaseIdeal = Math.round((tasa / TASA_MENSUAL) * 4);
  const plazo_base = Math.max(1, Math.min(plazoTotal, plazoBaseIdeal || plazoTotal));
  const semanas_prorroga = Math.max(0, plazoTotal - plazo_base);
  return {
    monto: money(monto),
    plazo_total: plazoTotal,
    plazo_base,
    semanas_prorroga,
    tasa_paquete: tasa,
    monto_total: total,
  };
}

const RECIBOS = [
  {
    codigo: 'CC-32',
    nombre: 'MARINA BLANDON ZAMORA',
    recibo: '001956',
    ...planProducto({ monto: 10000, plazoTotal: 7, tasaPaquete: 0.15 }),
    concepto: 'prestamo personal de inversion y consumo · plazo 7 semanas',
  },
  {
    codigo: 'CC-115',
    nombre: 'MARIA DE LOS ANGELES COREA ZAPATA',
    recibo: '001955',
    ...planProducto({ monto: 22000, plazoTotal: 6, tasaPaquete: 0.1 }),
    concepto: 'prestamo personal de inversion y consumo · plazo 6 semanas',
  },
];

function diasJson(raw) {
  if (Array.isArray(raw)) return JSON.stringify(raw);
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return JSON.stringify(p);
    } catch {
      /* */
    }
  }
  return JSON.stringify(['LUNES']);
}

function parseDias(raw) {
  if (Array.isArray(raw)) return raw.filter(Boolean);
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) ? p.filter(Boolean) : ['LUNES'];
    } catch {
      return ['LUNES'];
    }
  }
  return ['LUNES'];
}

async function main() {
  const adminRows = await query(`
    SELECT u.id, u.email FROM Usuarios u
    LEFT JOIN Roles r ON r.id = u.rol_id
    WHERE u.deleted_at IS NULL AND u.activo = 1
      AND (UPPER(COALESCE(r.nombre,'')) = 'ADMIN' OR u.id = 'USER-ADMIN-1' OR u.email LIKE '%admin%')
    LIMIT 1
  `);
  const adminId = adminRows[0]?.id || 'USER-ADMIN-1';

  const plan = [];
  const erroresPrep = [];

  for (const r of RECIBOS) {
    const clientes = await query(
      `SELECT c.id, c.nombre_completo, c.cobrador_id, c.cedula,
              u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre
       FROM Clientes c
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.id = ? AND c.deleted_at IS NULL LIMIT 1`,
      [r.codigo]
    );
    if (!clientes.length) {
      erroresPrep.push({ ...r, error: 'cliente no encontrado' });
      continue;
    }
    const c = clientes[0];

    const activos = await query(
      `SELECT id, monto_desembolsado, saldo_pendiente, estado, fecha_desembolso, numero_recibo_fisico
       FROM Prestamos
       WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo'
       ORDER BY fecha_desembolso DESC`,
      [r.codigo]
    );
    if (activos.length) {
      const ya = activos.find(
        (p) =>
          String(p.numero_recibo_fisico || '') === r.recibo ||
          (Math.abs(Number(p.monto_desembolsado) - r.monto) < 0.02 &&
            String(p.fecha_desembolso).slice(0, 10) === FECHA)
      );
      if (ya) {
        plan.push({
          ...r,
          cliente: c,
          omitir: true,
          motivo: 'ya_existe_activo',
          prestamo_id: ya.id,
        });
        continue;
      }
      erroresPrep.push({
        ...r,
        error: `tiene crédito activo saldo ${activos[0].saldo_pendiente}`,
      });
      continue;
    }

    // Heredar días de cobro del último préstamo
    const hist = await query(
      `SELECT dias_de_cobro, periodicidad, cobrador_entrega_id
       FROM Prestamos
       WHERE cliente_id = ? AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC LIMIT 1`,
      [r.codigo]
    );
    const dias = parseDias(hist[0]?.dias_de_cobro);
    const diasArr = dias.length ? dias : ['LUNES'];
    const calc = calcularCuotaYDistribucion(r.monto, r.plazo_base, diasArr, TASA_MENSUAL);

    // Check total matches receipt rate
    if (Math.abs(calc.montoTotalPagar - r.monto_total) > 0.5) {
      erroresPrep.push({
        ...r,
        error: `total calc ${calc.montoTotalPagar} != esperado ${r.monto_total}`,
        tasa_calc: calc.tasaInteresAplicada,
      });
      continue;
    }

    plan.push({
      ...r,
      cliente: c,
      omitir: false,
      dias: diasArr,
      periodicidad: hist[0]?.periodicidad || 'SEMANAL',
      calc,
      cobrador_id: c.cobrador_id,
      admin_id: adminId,
    });
  }

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          plan: plan.map((p) => ({
            codigo: p.codigo,
            nombre: p.nombre,
            recibo: p.recibo,
            desembolso: p.monto,
            plazo_base: p.plazo_base,
            prorroga: p.semanas_prorroga,
            plazo_final: p.plazo_base + (p.semanas_prorroga || 0),
            tasa: p.calc?.tasaInteresAplicada ?? p.tasa_paquete,
            total: p.calc?.montoTotalPagar ?? p.monto_total,
            cuota: p.calc?.cuotaSemanalBase,
            dias: p.dias,
            cobrador: p.cliente?.cobrador_email,
            omitir: p.omitir || false,
            motivo: p.motivo,
          })),
          erroresPrep,
          mensaje: 'CONFIRM_APLICAR_DESEM_4_8=yes para aplicar',
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  if (erroresPrep.length) {
    console.error('Abortado por errores de preparación', erroresPrep);
    await pool.end();
    process.exit(1);
  }

  const aplicados = [];
  const omitidos = [];
  const errores = [];
  const conn = await getConnection();

  try {
    for (const row of plan) {
      if (row.omitir) {
        omitidos.push(row);
        continue;
      }
      try {
        await conn.beginTransaction();

        // Re-check no activo
        const [act] = await conn.execute(
          `SELECT id FROM Prestamos
           WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
          [row.codigo]
        );
        if (act.length) {
          await conn.rollback();
          omitidos.push({ ...row, motivo: 'activo_al_aplicar' });
          continue;
        }

        const prestamoId = uuidv4();
        const diasJ = diasJson(row.dias);
        const cobradorReg = row.admin_id;
        const cobradorEnt = row.cobrador_id || row.admin_id;

        await conn.execute(
          `INSERT INTO Prestamos (
            id, cliente_id, fiador_id,
            monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
            cuota_semanal_base, monto_total_pagar, saldo_pendiente,
            frecuencia_semana, dias_de_cobro, periodicidad,
            renovacion_previa_id, estado, fecha_desembolso,
            numero_recibo_fisico, cobrador_registro_id, cobrador_entrega_id, is_synced
          ) VALUES (
            ?, ?, NULL,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            NULL, 'Activo', ?,
            ?, ?, ?, 1
          )`,
          [
            prestamoId,
            row.codigo,
            row.monto,
            row.plazo_base,
            row.calc.tasaInteresAplicada,
            row.calc.cuotaSemanalBase,
            row.calc.montoTotalPagar,
            row.calc.montoTotalPagar,
            row.calc.frecuenciaSemanal || row.dias.length || 1,
            diasJ,
            row.periodicidad || 'SEMANAL',
            FECHA,
            row.recibo,
            cobradorReg,
            cobradorEnt,
          ]
        );

        if (row.semanas_prorroga > 0) {
          await aplicarProrrogaEnNube(conn, {
            prestamo_id: prestamoId,
            semanas_extra: row.semanas_prorroga,
            comentario: `Recibo ${row.recibo} (4/8): plazo recibo ${row.plazo_total} sem = producto ${row.plazo_base} @${(row.tasa_paquete * 100).toFixed(0)}% + ${row.semanas_prorroga} prórroga`,
            operador_id: row.admin_id,
          });
        }

        await conn.commit();

        const [final] = await query(
          `SELECT p.id, p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
                  p.monto_total_pagar, p.saldo_pendiente, p.cuota_semanal_base,
                  p.fecha_desembolso, p.numero_recibo_fisico, p.estado,
                  (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
                   WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS prorroga
           FROM Prestamos p WHERE p.id = ?`,
          [prestamoId]
        );

        aplicados.push({
          codigo: row.codigo,
          nombre: row.nombre,
          recibo: row.recibo,
          prestamo_id: prestamoId,
          desembolso: Number(final?.monto_desembolsado),
          total: Number(final?.monto_total_pagar),
          saldo: Number(final?.saldo_pendiente),
          tasa: Number(final?.tasa_interes_aplicada),
          cuota: Number(final?.cuota_semanal_base),
          plazo: Number(final?.plazo_semanas),
          prorroga: Number(final?.prorroga || 0),
          fecha: FECHA,
          cobrador: row.cliente.cobrador_email,
          concepto: row.concepto,
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ codigo: row.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  await bumpCarteraVersion();

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(aplicados.length ? aplicados : [{ ok: 0 }]),
    'Aplicados'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(omitidos.length ? omitidos.map((o) => ({
      codigo: o.codigo,
      motivo: o.motivo,
      prestamo_id: o.prestamo_id,
    })) : [{ ok: 1 }]),
    'Omitidos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1 }]),
    'Errores'
  );
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        success: true,
        aplicados: aplicados.length,
        omitidos: omitidos.length,
        errores: errores.length,
        detalle: aplicados,
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});
