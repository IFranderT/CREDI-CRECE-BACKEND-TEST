/**
 * Auditoría SOLO LECTURA: Cartera cedicrece a 16072026.xlsx
 * No importa ni modifica el sistema.
 */
const path = require('path');
const XLSX = require('xlsx');
const { normalizarCedula, validarCedula } = require('../utils/cedulaNic');
const {
  parseTasaMensualInput,
  calcularCuotaYDistribucion,
} = require('../utils/finanzasNube');

const ARCHIVO = path.join(__dirname, '../../../Cartera cedicrece a 16072026.xlsx');

const DIAS_ALIASES = {
  L: 'LUNES', LU: 'LUNES', LUN: 'LUNES', LUNES: 'LUNES',
  M: 'MARTES', MA: 'MARTES', MAR: 'MARTES', MARTES: 'MARTES',
  X: 'MIERCOLES', MI: 'MIERCOLES', MIE: 'MIERCOLES', MIERCOLES: 'MIERCOLES',
  J: 'JUEVES', JU: 'JUEVES', JUE: 'JUEVES', JUEVES: 'JUEVES',
  V: 'VIERNES', VI: 'VIERNES', VIE: 'VIERNES', VIERNES: 'VIERNES',
  S: 'SABADO', SA: 'SABADO', SAB: 'SABADO', SABADO: 'SABADO',
  D: 'DOMINGO', DO: 'DOMINGO', DOM: 'DOMINGO', DOMINGO: 'DOMINGO',
};
const DIAS_OK = new Set(Object.values(DIAS_ALIASES));

const normKey = (k) =>
  String(k || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_');

/** Como el importador actual (cargaMasivaPrestamos.num) — NO limpia C$ */
const numImportador = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
};

/** Parser correcto para este Excel */
const numLoose = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v)
    .replace(/C\$/gi, '')
    .replace(/\$/g, '')
    .replace(/\s/g, '')
    .replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const parseDiasCobro = (raw) => {
  if (!raw) return [];
  const partes = String(raw)
    .split(/[,;|/+\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const dias = [];
  for (const p of partes) {
    const k = normKey(p).toUpperCase().replace(/_/g, '');
    const dia = DIAS_ALIASES[k] || null;
    if (dia && !dias.includes(dia)) dias.push(dia);
    else if (!dia) dias.push(`¿${p}?`);
  }
  return dias;
};

/** Fechas del Excel: D-M-YYYY / D/M/YY */
const parseFechaExcel = (v) => {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  let m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (m) {
    const d = m[1].padStart(2, '0');
    const mo = m[2].padStart(2, '0');
    return `${m[3]}-${mo}-${d}`;
  }
  m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2})$/);
  if (m) {
    const d = m[1].padStart(2, '0');
    const mo = m[2].padStart(2, '0');
    const yy = Number(m[3]);
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    return `${yyyy}-${mo}-${d}`;
  }
  return null;
};

/** Como parseFechaISO del importador (falla con D-M-YYYY) */
const parseFechaImportador = (v) => {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(s.includes('T') ? s : `${s}T12:00:00`);
  if (!Number.isNaN(d.getTime())) {
    try {
      return d.toISOString().split('T')[0];
    } catch {
      return null;
    }
  }
  return null;
};

function main() {
  const wb = XLSX.readFile(ARCHIVO, { cellDates: true, raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });

  console.log('=== AUDITORÍA CARGA MASIVA (solo lectura) ===');
  console.log('Archivo:', ARCHIVO);
  console.log('Hoja:', wb.SheetNames[0]);
  console.log('Filas de datos:', rows.length);

  const headers = Object.keys(rows[0] || {});
  console.log('\nColumnas:', headers);

  const issues = {
    headers_espacios: headers.filter((h) => h !== h.trim()),
    moneda_rompe_importador: 0,
    fecha_rompe_importador: 0,
    cobrador_no_email: [],
    cedula_invalida: [],
    cedula_dup: [],
    dias_invalidos: [],
    dias_tipos: {},
    tasa_alta: [],
    saldo_gt_contrato: [],
    pagado_no_cuadra: [],
    semanas_0_con_pagos: [],
    semanas_gt_plazo: [],
    prorroga_obs: [],
    vencido_obs: [],
    telefono_malo: [],
    sin_gps: 0,
    sin_orden: 0,
  };

  const seen = new Map();
  let sumaCapital = 0;
  let sumaSaldo = 0;
  let filasOkTeoricas = 0;

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    const fila = i + 2;
    const src = {};
    for (const [k, v] of Object.entries(raw)) src[normKey(k)] = v;

    const montoRaw = src.monto_desembolsado;
    const saldoRaw = src.saldo_pendiente;
    const pagadoRaw = src.monto_pagado_historico;
    const fechaRaw = src.fecha_desembolso;
    const ultimoRaw = src.fecha_ultimo_abono;

    const montoImp = numImportador(montoRaw);
    const saldoImp = numImportador(saldoRaw);
    const monto = numLoose(montoRaw);
    const saldo = numLoose(saldoRaw);
    const pagado = numLoose(pagadoRaw) ?? 0;

    if (montoImp == null && monto != null) issues.moneda_rompe_importador += 1;
    if (saldoImp == null && saldo != null) issues.moneda_rompe_importador += 1;

    const fechaOk = parseFechaExcel(fechaRaw);
    const fechaImp = parseFechaImportador(fechaRaw);
    if (fechaOk && (!fechaImp || fechaImp !== fechaOk)) issues.fecha_rompe_importador += 1;
    // también último abono
    if (String(ultimoRaw || '').trim()) {
      const uOk = parseFechaExcel(ultimoRaw);
      const uImp = parseFechaImportador(ultimoRaw);
      if (uOk && (!uImp || uImp !== uOk)) issues.fecha_rompe_importador += 1;
    }

    const cob = String(src.cobrador_email || '').trim();
    if (cob && !cob.includes('@')) {
      issues.cobrador_no_email.push({ fila, cobrador: cob, nombre: src.nombre_completo });
    }

    const ced = normalizarCedula(String(src.cedula || '').trim());
    const vCed = validarCedula(ced);
    if (!vCed.ok) {
      issues.cedula_invalida.push({ fila, cedula: src.cedula, error: vCed.error, nombre: src.nombre_completo });
    } else if (seen.has(ced)) {
      issues.cedula_dup.push({ fila, otra: seen.get(ced), cedula: ced, nombre: src.nombre_completo });
    } else {
      seen.set(ced, fila);
    }

    const diasRaw = String(src.dias_cobro || '').trim();
    issues.dias_tipos[diasRaw || '(vacío)'] = (issues.dias_tipos[diasRaw || '(vacío)'] || 0) + 1;
    const dias = parseDiasCobro(diasRaw);
    const malos = dias.filter((d) => !DIAS_OK.has(d));
    if (!dias.length || malos.length) {
      issues.dias_invalidos.push({ fila, raw: diasRaw, parseado: dias, nombre: src.nombre_completo });
    }

    const tasa = parseTasaMensualInput(src.tasa_mensual);
    if (tasa > 0.35) {
      issues.tasa_alta.push({ fila, tasa_raw: src.tasa_mensual, tasa, nombre: src.nombre_completo });
    }

    const plazo = Math.floor(Number(src.plazo_semanas) || 0);
    const sem = Math.max(0, Math.floor(Number(src.semanas_pagadas) || 0));

    if (monto > 0 && plazo > 0 && saldo != null) {
      const dist = calcularCuotaYDistribucion(
        monto,
        plazo,
        dias.filter((d) => DIAS_OK.has(d)).length ? dias.filter((d) => DIAS_OK.has(d)) : ['LUNES'],
        tasa
      );
      const total = dist.montoTotalPagar;
      sumaCapital += monto;
      sumaSaldo += saldo;
      filasOkTeoricas += 1;

      if (saldo > total + 1) {
        issues.saldo_gt_contrato.push({
          fila,
          nombre: src.nombre_completo,
          capital: monto,
          plazo,
          tasa,
          dias: dias.join(','),
          total_contrato: total,
          saldo,
          exceso: Number((saldo - total).toFixed(2)),
        });
      }

      const pagadoEsperado = Number((total - saldo).toFixed(2));
      if (Math.abs(pagadoEsperado - pagado) > 2) {
        issues.pagado_no_cuadra.push({
          fila,
          nombre: src.nombre_completo,
          total,
          saldo,
          pagado_archivo: pagado,
          pagado_por_saldo: pagadoEsperado,
          diff: Number(Math.abs(pagadoEsperado - pagado).toFixed(2)),
        });
      }

      if (pagado > 1 && sem === 0) {
        issues.semanas_0_con_pagos.push({ fila, nombre: src.nombre_completo, pagado, sem });
      }
      if (sem > plazo) {
        issues.semanas_gt_plazo.push({ fila, nombre: src.nombre_completo, sem, plazo });
      }
    }

    const obs = String(src.observaciones || '');
    if (/prorroga/i.test(obs)) {
      issues.prorroga_obs.push({ fila, nombre: src.nombre_completo, obs: obs.slice(0, 100) });
    }
    if (/vencid/i.test(obs)) {
      issues.vencido_obs.push({ fila, nombre: src.nombre_completo, obs: obs.slice(0, 100) });
    }

    const tel = String(src.telefono || '').replace(/\D/g, '');
    if (tel && tel.length !== 8) {
      issues.telefono_malo.push({ fila, telefono: src.telefono, nombre: src.nombre_completo });
    }

    if (!String(src.latitud || '').trim() || !String(src.longitud || '').trim()) issues.sin_gps += 1;
    if (!String(src.orden_visita || '').trim()) issues.sin_orden += 1;
  }

  console.log('\n========== HALLAZGOS CRÍTICOS (impedirían carga limpia) ==========');
  console.log(`• Headers con espacios: ${JSON.stringify(issues.headers_espacios)}`);
  console.log(`• Filas donde moneda C$ rompe el importador actual: ${issues.moneda_rompe_importador}`);
  console.log(`• Filas donde fecha D-M-YYYY / D/M/YY rompe o desvía el importador: ${issues.fecha_rompe_importador}`);
  console.log(`• Cobrador sin email (@): ${issues.cobrador_no_email.length} (valores: ${[...new Set(issues.cobrador_no_email.map((x) => x.cobrador))].join(' | ')})`);
  console.log(`• Cédulas inválidas: ${issues.cedula_invalida.length}`);
  console.log(`• Cédulas duplicadas: ${issues.cedula_dup.length}`);

  console.log('\n========== TIPOS DE COBRO (dias_cobro) — TOTALIDAD ==========');
  const tipos = Object.entries(issues.dias_tipos).sort((a, b) => b[1] - a[1]);
  for (const [t, c] of tipos) console.log(`  ${String(c).padStart(3)} ×  "${t}"`);
  console.log(`  Días no reconocidos / mal parseados: ${issues.dias_invalidos.length}`);
  if (issues.dias_invalidos.length) {
    for (const x of issues.dias_invalidos.slice(0, 15)) console.log('   ', x);
  }

  console.log('\n========== INCONSISTENCIAS FINANCIERAS ==========');
  console.log(`• Capital sumado (parser laxo): C$ ${sumaCapital.toFixed(2)} (${filasOkTeoricas} filas)`);
  console.log(`• Saldo sumado: C$ ${sumaSaldo.toFixed(2)}`);
  console.log(`• Saldo > contrato teórico: ${issues.saldo_gt_contrato.length}`);
  for (const x of issues.saldo_gt_contrato.slice(0, 12)) console.log('   ', x);
  console.log(`• Pagado histórico no cuadra con total−saldo (±2): ${issues.pagado_no_cuadra.length}`);
  for (const x of issues.pagado_no_cuadra.slice(0, 12)) console.log('   ', x);
  console.log(`• semanas_pagadas=0 pero hay pagado histórico: ${issues.semanas_0_con_pagos.length}`);
  for (const x of issues.semanas_0_con_pagos.slice(0, 10)) console.log('   ', x);
  console.log(`• semanas_pagadas > plazo: ${issues.semanas_gt_plazo.length}`);

  console.log('\n========== OTROS ==========');
  console.log(`• Tasas > 35% mensual: ${issues.tasa_alta.length}`);
  for (const x of issues.tasa_alta.slice(0, 8)) console.log('   ', x);
  console.log(`• Observación pide prórroga: ${issues.prorroga_obs.length}`);
  for (const x of issues.prorroga_obs.slice(0, 15)) console.log('   ', x);
  console.log(`• Observación dice vencido: ${issues.vencido_obs.length}`);
  for (const x of issues.vencido_obs.slice(0, 15)) console.log('   ', x);
  console.log(`• Teléfono ≠ 8 dígitos: ${issues.telefono_malo.length}`);
  console.log(`• Sin GPS (lat/lng vacíos): ${issues.sin_gps}`);
  console.log(`• Sin orden_visita: ${issues.sin_orden}`);

  console.log('\n========== MUESTRA PARSER (fila 1) ==========');
  const r0 = rows[0];
  const s0 = {};
  for (const [k, v] of Object.entries(r0)) s0[normKey(k)] = v;
  console.log({
    monto_raw: s0.monto_desembolsado,
    num_importador: numImportador(s0.monto_desembolsado),
    num_correcto: numLoose(s0.monto_desembolsado),
    saldo_raw: s0.saldo_pendiente,
    saldo_importador: numImportador(s0.saldo_pendiente),
    saldo_correcto: numLoose(s0.saldo_pendiente),
    fecha_raw: s0.fecha_desembolso,
    fecha_importador: parseFechaImportador(s0.fecha_desembolso),
    fecha_correcta: parseFechaExcel(s0.fecha_desembolso),
    dias_raw: s0.dias_cobro,
    dias_parse: parseDiasCobro(s0.dias_cobro),
    cobrador: s0.cobrador_email,
    tasa_raw: s0.tasa_mensual,
    tasa: parseTasaMensualInput(s0.tasa_mensual),
  });

  console.log('\n=== FIN (nada modificado en el sistema) ===\n');
}

main();
