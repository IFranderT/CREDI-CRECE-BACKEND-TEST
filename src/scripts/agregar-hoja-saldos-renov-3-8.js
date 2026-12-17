/**
 * Agrega hoja al Excel de cobros 3-8-26 con saldos al 3/8
 * de las personas en Renovaciones 03082026.xlsx
 * (solo lectura nube + escribe hoja en 3-8-26.xlsx)
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { query } = require('../config/db');

const ROOT = path.join(__dirname, '../../..');
const FILE_COBROS = path.join(ROOT, '3-8-26.xlsx');
const FILE_RENOV = path.join(ROOT, 'Renovaciones 03082026.xlsx');
const BACKUP = path.join(ROOT, '3-8-26_antes_hoja_saldos_renov.xlsx');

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
  if (n == null || !Number.isFinite(Number(n))) return null;
  return Number(Number(n).toFixed(2));
}

(async () => {
  const renovRows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE_RENOV, { raw: true, cellDates: true }).Sheets['Hoja1'],
    { defval: null, raw: true }
  );

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula,
           u.nombre_completo AS cobrador_nube, u.email AS cobrador_email,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
           p.monto_total_pagar, p.fecha_desembolso, p.cuota_semanal_base, p.dias_de_cobro
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
    ORDER BY c.id, p.fecha_desembolso DESC
  `);

  const byCodigo = new Map();
  const byCedula = new Map();
  const byNombre = new Map();
  for (const r of cloud) {
    const push = (m, k) => {
      if (!k) return;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    };
    const cod = String(r.codigo || '').toUpperCase();
    push(byCodigo, cod);
    const m = cod.match(/(\d+)/);
    if (m) {
      push(byCodigo, String(Number(m[1])));
      push(byCodigo, `CC-${Number(m[1])}`);
    }
    push(byCedula, String(r.cedula || '').toUpperCase().replace(/\s/g, ''));
    push(byNombre, norm(r.nombre_completo));
  }

  const pagos = await query(`
    SELECT prestamo_id, monto_pagado, fecha_pago, registrado_por_admin, cobrador_id
    FROM Pagos
    WHERE deleted_at IS NULL
  `);
  const pagosByPrestamo = new Map();
  for (const p of pagos) {
    if (!pagosByPrestamo.has(p.prestamo_id)) pagosByPrestamo.set(p.prestamo_id, []);
    pagosByPrestamo.get(p.prestamo_id).push(p);
  }

  function fechaDiaISO(f) {
  if (f == null) return null;
  if (f instanceof Date && !Number.isNaN(f.getTime())) {
    // Las fechas de pago se guardaron a mediodía UTC (…12:00:00.000Z) = día calendario correcto
    return f.toISOString().slice(0, 10);
  }
  const s = String(f).replace('T', ' ');
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function saldosADia(prestamo, diaISO) {
  const lista = pagosByPrestamo.get(prestamo.prestamo_id) || [];
  const pagosDia = lista.filter((x) => fechaDiaISO(x.fecha_pago) === diaISO);
  const sumDia = pagosDia.reduce((s, x) => s + Number(x.monto_pagado || 0), 0);
  const sumAntes = lista
    .filter((x) => {
      const d = fechaDiaISO(x.fecha_pago);
      return d && d < diaISO;
    })
    .reduce((s, x) => s + Number(x.monto_pagado || 0), 0);
  const sumDespues = lista
    .filter((x) => {
      const d = fechaDiaISO(x.fecha_pago);
      return d && d > diaISO;
    })
    .reduce((s, x) => s + Number(x.monto_pagado || 0), 0);

  const saldoAhora = Number(prestamo.saldo_pendiente);
  // saldo al FINAL del 3/8 = saldo actual + pagos posteriores al 3/8
  const saldoFinDia = money(saldoAhora + sumDespues);
  const saldoInicioDia = money(saldoFinDia + sumDia);

  const total = Number(prestamo.monto_total_pagar);
  return {
    pago_3ago: money(sumDia),
    n_pagos_3ago: pagosDia.length,
    registrado_por_admin_3ago: pagosDia.some((x) => Number(x.registrado_por_admin) === 1) ? 1 : 0,
    saldo_inicio_3ago: saldoInicioDia,
    saldo_fin_3ago: saldoFinDia,
    saldo_inicio_3ago_via_total: money(Math.max(0, total - sumAntes)),
    saldo_fin_3ago_via_total: money(Math.max(0, total - sumAntes - sumDia)),
    saldo_actual_nube: money(saldoAhora),
    total_pagado_antes_3ago: money(sumAntes),
  };
}

  const filas = [];
  for (const r of renovRows) {
    const no = pick(r, 'No');
    const nombre = pick(r, 'nombre_completo');
    const cedula = String(pick(r, 'cedula') || '')
      .toUpperCase()
      .replace(/\s/g, '');
    const monDesNuevo = Number(pick(r, 'monto_desembolsado', ' monto_desembolsado'));
    const saldoNuevoExcel = Number(pick(r, 'saldo_pendiente', ' saldo_pendiente'));
    const fechaDesExcel = pick(r, 'fecha_desembolso');
    const fechaDesISO = fechaDesExcel
      ? new Date(fechaDesExcel).toISOString().slice(0, 10)
      : null;
    const cobradorExcel = pick(r, 'cobrador_email');
    const plazo = pick(r, 'plazo_semanas');
    const tasa = pick(r, 'tasa_mensual');
    const dias = pick(r, 'dias_cobro');

    let matches = [];
    if (no != null) {
      matches =
        byCodigo.get(String(no)) ||
        byCodigo.get(String(Number(no))) ||
        byCodigo.get(`CC-${Number(no)}`) ||
        [];
    }
    if (!matches.length && cedula) matches = byCedula.get(cedula) || [];
    if (!matches.length && nombre) matches = byNombre.get(norm(nombre)) || [];

    const seen = new Set();
    matches = matches.filter((x) => {
      if (seen.has(x.prestamo_id)) return false;
      seen.add(x.prestamo_id);
      return true;
    });

    // Preferir préstamo que tuvo movimiento el 3/8; si no, el más reciente
    let prestamo =
      matches.find((p) => {
        const s = saldosADia(p, '2026-08-03');
        return s.pago_3ago > 0;
      }) ||
      matches.find((p) => p.estado === 'Activo') ||
      matches[0] ||
      null;

    const s = prestamo ? saldosADia(prestamo, '2026-08-03') : null;

    let tipo = 'sin_match_nube';
    if (!prestamo) {
      tipo = 'cliente_nuevo_no_en_nube';
    } else if (prestamo.estado === 'Pagado' || Number(prestamo.saldo_pendiente) <= 0.01) {
      tipo = s && s.pago_3ago > 0 ? 'renovacion_liquidado_3ago' : 'renovacion_ya_pagado';
    } else if (s && s.pago_3ago > 0) {
      tipo = 'activo_con_cobro_3ago';
    } else {
      tipo = 'activo_sin_cobro_3ago';
    }

    filas.push({
      No: no,
      nombre_completo: nombre,
      cedula,
      cobrador_excel: cobradorExcel,
      tipo_caso: tipo,
      // Nube (crédito que existía al 3/8)
      codigo_nube: prestamo?.codigo || null,
      estado_prestamo_nube: prestamo?.estado || null,
      desembolso_nube: prestamo
        ? fechaDiaISO(prestamo.fecha_desembolso) || String(prestamo.fecha_desembolso || '').slice(0, 10)
        : null,
      monto_desembolsado_nube: prestamo ? money(prestamo.monto_desembolsado) : null,
      monto_total_pagar_nube: prestamo ? money(prestamo.monto_total_pagar) : null,
      cobrador_nube: prestamo?.cobrador_nube || null,
      // Saldos del 3/8 (crédito viejo / actual)
      saldo_inicio_3ago: s?.saldo_inicio_3ago ?? null,
      pago_form_3ago: s?.pago_3ago ?? null,
      n_pagos_3ago: s?.n_pagos_3ago ?? 0,
      cobro_por_admin_3ago: s?.registrado_por_admin_3ago ?? null,
      saldo_fin_3ago: s?.saldo_fin_3ago ?? null,
      saldo_actual_nube: s?.saldo_actual_nube ?? null,
      // Propuesta del archivo Renovaciones (crédito NUEVO, no es saldo viejo)
      renov_fecha_desembolso: fechaDesISO,
      renov_monto_desembolsado: Number.isFinite(monDesNuevo) ? monDesNuevo : null,
      renov_saldo_inicial_excel: Number.isFinite(saldoNuevoExcel) ? saldoNuevoExcel : null,
      renov_plazo_semanas: plazo,
      renov_tasa_mensual: tasa,
      renov_dias_cobro: dias,
      nota:
        !prestamo
          ? 'No existe en nube: fila de Renovaciones es crédito NUEVO a cargar (no hay saldo 3/8).'
          : s && s.pago_3ago > 0 && s.saldo_fin_3ago <= 0.01
            ? 'El 3/8 liquidó el crédito viejo (saldo fin día = 0). El saldo del Excel Renovaciones es el NUEVO préstamo aún no cargado.'
            : prestamo.estado === 'Activo'
              ? 'Sigue activo en nube. Renovaciones propone otro desembolso; no confundir con saldo de cobro 3/8.'
              : 'Crédito en nube sin cobro 3/8 o ya pagado antes.',
    });
  }

  // Backup y escribir hoja
  fs.copyFileSync(FILE_COBROS, BACKUP);
  const wb = XLSX.readFile(FILE_COBROS, { raw: true, cellDates: true, cellStyles: true });
  const sheetName = 'Saldos_renovaciones_3ago';
  // quitar hoja previa si re-ejecutan
  if (wb.SheetNames.includes(sheetName)) {
    delete wb.Sheets[sheetName];
    wb.SheetNames = wb.SheetNames.filter((n) => n !== sheetName);
  }
  const ws = XLSX.utils.json_to_sheet(filas);
  // anchos útiles
  ws['!cols'] = [
    { wch: 6 },
    { wch: 36 },
    { wch: 16 },
    { wch: 12 },
    { wch: 28 },
    { wch: 10 },
    { wch: 10 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 16 },
    { wch: 14 },
    { wch: 12 },
    { wch: 10 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 10 },
    { wch: 10 },
    { wch: 20 },
    { wch: 70 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, FILE_COBROS);

  console.log(
    JSON.stringify(
      {
        ok: true,
        archivo: FILE_COBROS,
        hoja: sheetName,
        filas: filas.length,
        backup: BACKUP,
        resumen: filas.map((f) => ({
          No: f.No,
          nombre: f.nombre_completo,
          tipo: f.tipo_caso,
          saldo_ini: f.saldo_inicio_3ago,
          pago: f.pago_form_3ago,
          saldo_fin: f.saldo_fin_3ago,
          renov_saldo: f.renov_saldo_inicial_excel,
        })),
      },
      null,
      2
    )
  );
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
