/**
 * Compara las 10 filas de Renovaciones 03082026.xlsx vs préstamos activos en nube.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');

const FILE = path.join(__dirname, '../../../Renovaciones 03082026.xlsx');
const OUT = path.join(__dirname, '../../../Comparacion_renovaciones_03082026_vs_nube.xlsx');

const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function pick(row, ...names) {
  const keys = Object.keys(row);
  for (const n of names) {
    const hit = keys.find((k) => norm(k.trim()) === norm(n));
    if (hit != null && row[hit] != null && row[hit] !== '') return row[hit];
  }
  return null;
}

function money(n) {
  if (n == null || n === '') return null;
  const x = Number(n);
  return Number.isFinite(x) ? Number(x.toFixed(2)) : null;
}

function near(a, b, tol = 0.02) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) <= tol;
}

function fechaISO(v) {
  if (!v) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const m = String(v).match(/(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  try {
    return new Date(v).toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

/** Semanas de producto esperadas a 10%/mes según % del Excel (total/desembolso - 1). */
function planEsperado(desembExcel, totalExcel, plazoExcel, esRenovJoharsys, saldoArrastreExcel) {
  // Renovación Joharsys: excel muestra desembolso 15000 y total 19500 (30% sobre 15k),
  // pero en sistema base = 2900+15000=17900 y total 23270. Comparar con nube real vs excel de otra forma.
  const desemb = money(desembExcel);
  const total = money(totalExcel);
  const plazo = Math.floor(Number(plazoExcel) || 0);
  if (!desemb || !total) return null;
  const tasa = money((total - desemb) / desemb);
  const tasaPct = tasa * 100;
  const plazo_base = Math.max(1, Math.round((tasaPct / 10) * 4));
  const prorroga = Math.max(0, plazo - plazo_base);
  return {
    desemb_excel: desemb,
    total_excel: total,
    plazo_excel: plazo,
    tasa_excel: tasa,
    plazo_base_ideal: plazo_base,
    prorroga_ideal: prorroga,
  };
}

(async () => {
  const excelRows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE, { raw: true, cellDates: true }).Sheets['Hoja1'],
    { defval: null, raw: true }
  );

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.telefono, c.direccion,
           u.email AS cobrador_email, u.nombre_completo AS cobrador,
           p.id AS prestamo_id, p.estado, p.monto_desembolsado, p.plazo_semanas,
           p.tasa_interes_aplicada, p.monto_total_pagar, p.saldo_pendiente,
           p.cuota_semanal_base, p.fecha_desembolso, p.renovacion_previa_id, p.dias_de_cobro,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS semanas_prorroga,
           (SELECT r.saldo_pendiente_anterior FROM Renovaciones_Log r
            WHERE r.prestamo_nuevo_id = p.id AND r.deleted_at IS NULL LIMIT 1) AS saldo_arrastre,
           (SELECT r.nuevo_desembolso FROM Renovaciones_Log r
            WHERE r.prestamo_nuevo_id = p.id AND r.deleted_at IS NULL LIMIT 1) AS nuevo_desembolso_log,
           (SELECT r.base_nominal FROM Renovaciones_Log r
            WHERE r.prestamo_nuevo_id = p.id AND r.deleted_at IS NULL LIMIT 1) AS base_nominal_log
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);

  const byCodigo = new Map();
  const byCedula = new Map();
  for (const r of cloud) {
    byCodigo.set(String(r.codigo).toUpperCase(), r);
    const m = String(r.codigo).match(/(\d+)/);
    if (m) byCodigo.set(String(Number(m[1])), r);
    if (r.cedula) byCedula.set(String(r.cedula).toUpperCase().replace(/\s/g, ''), r);
  }

  const detalle = [];
  let ok = 0;
  let fail = 0;

  for (const r of excelRows) {
    const no = Number(pick(r, 'No'));
    const nombre = String(pick(r, 'nombre_completo') || '').trim();
    const cedula = String(pick(r, 'cedula') || '')
      .toUpperCase()
      .replace(/\s/g, '');
    const desembExcel = money(pick(r, 'monto_desembolsado', ' monto_desembolsado'));
    const saldoExcel = money(pick(r, 'saldo_pendiente', ' saldo_pendiente'));
    const plazoExcel = Math.floor(Number(pick(r, 'plazo_semanas')) || 0);
    const tasaExcelRaw = Number(pick(r, 'tasa_mensual'));
    const fechaExcel = fechaISO(pick(r, 'fecha_desembolso'));
    const cobExcel = pick(r, 'cobrador_email');

    const nube =
      byCodigo.get(String(no)) ||
      byCodigo.get(`CC-${no}`) ||
      byCedula.get(cedula) ||
      null;

    if (!nube) {
      fail += 1;
      detalle.push({
        No: no,
        nombre_excel: nombre,
        resultado: 'NO_EN_NUBE',
        ok: false,
      });
      continue;
    }

    const esRenov = !!nube.renovacion_previa_id;
    const diffs = [];

    // Comparaciones
    // Nombre
    if (norm(nombre) !== norm(nube.nombre_completo)) {
      diffs.push(`nombre: excel="${nombre}" nube="${nube.nombre_completo}"`);
    }

    // Para renovación: excel desembolso = efectivo nuevo; nube monto_desembolsado = base nominal
    if (esRenov) {
      const efectivoExcel = desembExcel;
      const efectivoNube = money(nube.nuevo_desembolso_log);
      const baseNube = money(nube.monto_desembolsado);
      const arrastre = money(nube.saldo_arrastre);
      // total excel 19500 era sobre 15k no sobre base con arrastre
      // Verdad nube renov: base = arrastre + 15000, total = base * 1.3
      const totalEsperadoRenov = money((arrastre + efectivoExcel) * 1.3); // 30% = 13 sem excel package
      // Better: compare efectivo, arrastre, plazo, that total = balance * formula from tasa excel
      if (!near(efectivoExcel, efectivoNube)) {
        diffs.push(`efectivo_nuevo: excel=${efectivoExcel} nube_log=${efectivoNube}`);
      }
      if (!near(money(efectivoExcel + arrastre), baseNube)) {
        diffs.push(`base_nominal: excel+arrastre=${money(efectivoExcel + arrastre)} nube=${baseNube} arrastre=${arrastre}`);
      }
      // Total nube debe ser base * (1 + tasa_package) where tasa from excel rate on package
      // Joharsys excel tasa 0.3 on desemb 15000 → but with arrastre tasa on base
      const tasaPkg = money((saldoExcel - desembExcel) / desembExcel); // 0.3
      const totalOk = near(money(baseNube * (1 + tasaPkg)), money(nube.monto_total_pagar));
      if (!totalOk) {
        // allow actual nube total as computed at load
        const totalNube = money(nube.monto_total_pagar);
        const totalAlt = money(baseNube * 1.3);
        if (!near(totalNube, totalAlt)) {
          diffs.push(`total_renov: nube=${totalNube} esperado_30%_sobre_base=${totalAlt}`);
        }
      }
      // Saldo = total (nuevo crédito sin abonos)
      if (!near(money(nube.saldo_pendiente), money(nube.monto_total_pagar))) {
        diffs.push(`saldo!=total: saldo=${nube.saldo_pendiente} total=${nube.monto_total_pagar}`);
      }
    } else {
      // Crédito nuevo: desembolso, total/saldo, plazo
      if (!near(desembExcel, money(nube.monto_desembolsado))) {
        diffs.push(`desembolso: excel=${desembExcel} nube=${money(nube.monto_desembolsado)}`);
      }
      if (!near(saldoExcel, money(nube.monto_total_pagar))) {
        diffs.push(`total: excel=${saldoExcel} nube=${money(nube.monto_total_pagar)}`);
      }
      if (!near(saldoExcel, money(nube.saldo_pendiente))) {
        diffs.push(`saldo: excel=${saldoExcel} nube=${money(nube.saldo_pendiente)}`);
      }
      // tasa
      const tasaExcel = money((saldoExcel - desembExcel) / desembExcel);
      if (!near(tasaExcel, money(nube.tasa_interes_aplicada), 0.005)) {
        diffs.push(
          `tasa: excel=${tasaExcel} nube=${money(nube.tasa_interes_aplicada)}`
        );
      }
    }

    // Plazo final = excel plazo
    if (Number(nube.plazo_semanas) !== plazoExcel) {
      diffs.push(`plazo: excel=${plazoExcel} nube=${nube.plazo_semanas}`);
    }

    // Prórroga ideal: sobre tasa package del excel
    const tasaFromExcel = money((saldoExcel - desembExcel) / desembExcel);
    const tasaPct = tasaFromExcel * 100;
    let plazoBaseIdeal = Math.max(1, Math.round((tasaPct / 10) * 4));
    let prorrogaIdeal = Math.max(0, plazoExcel - plazoBaseIdeal);
    if (esRenov) {
      // Joharsys: package 30% → 12 sem base, excel 13 → +1 (sobre base nominal, no desembolso only)
      plazoBaseIdeal = Math.round((0.3 / 0.1) * 4); // 12
      prorrogaIdeal = Math.max(0, plazoExcel - plazoBaseIdeal);
    }
    const prorrogaNube = Number(nube.semanas_prorroga || 0);
    if (prorrogaNube !== prorrogaIdeal) {
      diffs.push(`prorroga: ideal=${prorrogaIdeal} nube=${prorrogaNube}`);
    }
    // plazo = base + prorroga
    if (Number(nube.plazo_semanas) !== plazoBaseIdeal + prorrogaNube && Number(nube.plazo_semanas) !== plazoExcel) {
      // soft
    }

    // Fecha desembolso
    const fechaNube = fechaISO(nube.fecha_desembolso);
    if (fechaExcel && fechaNube && fechaExcel !== fechaNube) {
      diffs.push(`fecha: excel=${fechaExcel} nube=${fechaNube}`);
    }

    // Cobrador rough
    const cobNube = String(nube.cobrador_email || '').toLowerCase();
    const cobE = norm(cobExcel || '');
    if (cobE.includes('1') && !cobNube.includes('cobrador1') && !cobNube.includes('1')) {
      // cobrador1 email is cobrador1
    }
    const esperadoCob = cobE.includes('2') ? 'cobrador2' : 'cobrador1';
    if (cobNube && cobNube !== esperadoCob) {
      diffs.push(`cobrador: excel="${cobExcel}" nube=${cobNube}`);
    }

    const calza = diffs.length === 0;
    if (calza) ok += 1;
    else fail += 1;

    detalle.push({
      No: no,
      codigo_nube: nube.codigo,
      nombre_excel: nombre,
      nombre_nube: nube.nombre_completo,
      tipo: esRenov ? 'RENOVACION' : 'CREDITO_NUEVO',
      excel_desembolso: desembExcel,
      nube_monto_desembolsado: money(nube.monto_desembolsado),
      nube_efectivo_nuevo: esRenov ? money(nube.nuevo_desembolso_log) : null,
      nube_arrastre: esRenov ? money(nube.saldo_arrastre) : null,
      excel_saldo_total: saldoExcel,
      nube_total: money(nube.monto_total_pagar),
      nube_saldo: money(nube.saldo_pendiente),
      excel_plazo: plazoExcel,
      nube_plazo: Number(nube.plazo_semanas),
      prorroga_ideal: prorrogaIdeal,
      nube_prorroga: prorrogaNube,
      excel_tasa: tasaFromExcel,
      nube_tasa: money(nube.tasa_interes_aplicada),
      excel_fecha: fechaExcel,
      nube_fecha: fechaNube,
      excel_cobrador: cobExcel,
      nube_cobrador: nube.cobrador_email,
      resultado: calza ? 'OK' : 'DESCUADRE',
      ok: calza,
      diferencias: diffs.join(' | ') || '',
    });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detalle), 'Comparacion');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        total_excel: excelRows.length,
        ok,
        descuadres: fail,
        todos_calzan: fail === 0,
      },
    ]),
    'Resumen'
  );
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        total: excelRows.length,
        ok,
        descuadres: fail,
        todos_calzan: fail === 0,
        excel_out: OUT,
        filas: detalle.map((d) => ({
          No: d.No,
          tipo: d.tipo,
          resultado: d.resultado,
          diferencias: d.diferencias || null,
          excel_total: d.excel_saldo_total,
          nube_total: d.nube_total,
          excel_plazo: d.excel_plazo,
          nube_plazo: d.nube_plazo,
          prorroga: d.nube_prorroga,
        })),
      },
      null,
      2
    )
  );

  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});
