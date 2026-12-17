/**
 * Regenera Saldos de Cartera 31072026_carga.xlsx:
 * - Nombres → primer/segundo nombre y apellidos
 * - plazo_semanas = semanas justas del paquete; resto → semanas_prorroga
 * - tasa_mensual = 10 (mensual del motor; interés total = paquete original)
 * - Conserva cobrador_email del _carga anterior si existe (mapeo cobrador1/2)
 *
 * node src/scripts/ajustar-carga-nombres-plazo.js
 */
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { splitNombreCompleto } = require('../utils/cliente');
const { parseTasaMensualInput } = require('../utils/finanzasNube');
const {
  plazoBasePorTasa,
  normalizarFila,
  resolverImportacionFinanciera,
} = require('../utils/cargaMasivaPrestamos');
const { normalizarCedula } = require('../utils/cedulaNic');

const ROOT = path.join(__dirname, '../../..');
const ORIG = path.join(ROOT, 'Saldos de Cartera 31072026.xlsx');
const OUT = path.join(ROOT, 'Saldos de Cartera 31072026_carga.xlsx');

function money(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/C\$/gi, '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/[%\s,]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function keyOf(row, want) {
  const w = want.toLowerCase();
  return Object.keys(row).find((k) => k.trim().toLowerCase().replace(/\s+/g, '_') === w);
}

function get(row, want) {
  const k = keyOf(row, want);
  return k != null ? row[k] : undefined;
}

function cleanNombre(nombre) {
  return String(nombre || '')
    .replace(/\s*\(\s*HNO\s*\)/gi, '')
    .replace(/\s*\(\s*HNA\s*\)/gi, '')
    .replace(/\s*\(\s*Hermano\s*\)/gi, '')
    .replace(/\s*\(\s*Hermana\s*\)/gi, '')
    .replace(/\s+HNO\b/gi, '')
    .replace(/\s+HNA\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function fechaISO(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = String(v || '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
}

function main() {
  if (!fs.existsSync(ORIG)) {
    console.error('No existe', ORIG);
    process.exit(1);
  }

  const cobByCode = new Map();
  if (fs.existsSync(OUT)) {
    const prev = XLSX.utils.sheet_to_json(
      XLSX.readFile(OUT, { cellDates: true, raw: true }).Sheets[
        XLSX.readFile(OUT, { cellDates: true, raw: true }).SheetNames[0]
      ],
      { defval: null, raw: true }
    );
    // re-read once cleanly
  }
  if (fs.existsSync(OUT)) {
    const wbP = XLSX.readFile(OUT, { cellDates: true, raw: true });
    const prev = XLSX.utils.sheet_to_json(wbP.Sheets[wbP.SheetNames[0]], {
      defval: null,
      raw: true,
    });
    for (const r of prev) {
      if (r.codigo_cliente != null) cobByCode.set(String(r.codigo_cliente), r.cobrador_email);
      if (r.cedula) cobByCode.set(String(r.cedula).replace(/\/\d+$/, ''), r.cobrador_email);
    }
  }

  const wb = XLSX.readFile(ORIG, { cellDates: true, raw: true });
  const orows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
    raw: true,
  });

  const seen = new Map();
  const exportRows = [];

  for (const row of orows) {
    const code = get(row, 'no') ?? row.No ?? get(row, 'codigo_cliente');
    let cob = cobByCode.get(String(code));
    if (!cob) {
      const raw = String(get(row, 'cobrador_email') || '').trim();
      if (/cobrador\s*1/i.test(raw) || raw === '1' || /vielka/i.test(raw)) cob = 'cobrador1';
      else if (/cobrador\s*2/i.test(raw) || raw === '2') cob = 'cobrador2';
      else cob = raw;
    }

    let base = normalizarCedula(get(row, 'cedula'));
    base = String(base || '').replace(/\/\d+$/, '');
    if (!base || base === '0') base = '0';
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    const cedula = n === 1 ? (base === '0' ? '0' : base) : `${base}/${n}`;

    let nom = cleanNombre(get(row, 'nombre_completo') || '');
    if (n > 1) nom = `${nom} /${n}`.replace(/\s{2,}/g, ' ').trim();
    const parts = splitNombreCompleto(nom);

    const tasaPaquete = parseTasaMensualInput(get(row, 'tasa_mensual') ?? '10');
    const ideal = plazoBasePorTasa(tasaPaquete) || 4;
    const tot = Math.max(1, Math.floor(num(get(row, 'plazo_semanas')) || ideal));
    let plazo_semanas;
    let semanas_prorroga;
    if (tot > ideal) {
      plazo_semanas = ideal;
      semanas_prorroga = tot - ideal;
    } else {
      plazo_semanas = tot;
      semanas_prorroga = 0;
    }

    const monto = money(get(row, 'monto_desembolsado'));
    const saldo = money(get(row, 'saldo_pendiente'));
    // total con interés del paquete = mon * (1 + tasaPaquete); motor: 10% × (plazo/4) = tasapaquete si ideal
    const tasaPaq = tasaPaquete > 1 ? tasaPaquete / 100 : tasaPaquete;
    const totalContrato =
      monto != null && plazo_semanas > 0
        ? Number((monto * (1 + (0.1 * plazo_semanas) / 4)).toFixed(2))
        : null;
    let pagado = '';
    if (totalContrato != null && saldo != null) {
      pagado = Number(Math.max(0, totalContrato - Math.min(saldo, totalContrato)).toFixed(2));
    }

    exportRows.push({
      codigo_cliente: code,
      cedula,
      documento_tipo: 'nacional',
      primer_nombre: parts.primer_nombre || '',
      segundo_nombre: parts.segundo_nombre || '',
      primer_apellido: parts.primer_apellido || '',
      segundo_apellido: parts.segundo_apellido || '',
      nombre_completo: parts.nombre_completo || nom,
      telefono: get(row, 'telefono') || '',
      direccion: get(row, 'direccion') || '',
      actividad_economica: get(row, 'actividad_economica') || '',
      cobrador_email: cob || '',
      monto_desembolsado: monto,
      plazo_semanas,
      semanas_prorroga,
      tasa_mensual: 10,
      dias_cobro: get(row, 'dias_cobro') || '',
      fecha_desembolso: fechaISO(get(row, 'fecha_desembolso')),
      saldo_pendiente: saldo,
      monto_pagado_historico: pagado,
      fecha_ultimo_abono: fechaISO(get(row, 'fecha_ultimo_abono')) || '',
      semanas_pagadas: get(row, 'semanas_pagadas') || '',
      latitud: get(row, 'latitud') || '',
      longitud: get(row, 'longitud') || '',
      orden_visita: get(row, 'orden_visita') || '',
    });
  }

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(exportRows), 'carga');
  XLSX.writeFile(outWb, OUT);

  const combos = {};
  for (const r of exportRows) {
    const k = `${r.plazo_semanas}+${r.semanas_prorroga}`;
    combos[k] = (combos[k] || 0) + 1;
  }
  const emails = {};
  for (const r of exportRows) {
    emails[r.cobrador_email] = (emails[r.cobrador_email] || 0) + 1;
  }
  let missNom = 0;
  let missApe = 0;
  let saldoAlto = 0;
  for (const r of exportRows) {
    if (!r.primer_nombre) missNom += 1;
    if (!r.primer_apellido) missApe += 1;
    const f = normalizarFila(r, 0);
    if (f._omitir) continue;
    const res = resolverImportacionFinanciera(f);
    if (f.saldo_pendiente != null && f.saldo_pendiente > res.fin.montoTotalPagar + 0.02) {
      saldoAlto += 1;
    }
  }
  const y = exportRows.find((r) => /YESSICA CAROLINA GONZALEZ/i.test(r.nombre_completo));
  const fy = y ? normalizarFila(y, 0) : null;
  const resy = fy ? resolverImportacionFinanciera(fy) : null;

  const resumen = {
    filas: exportRows.length,
    withPr: exportRows.filter((r) => r.semanas_prorroga > 0).length,
    combos,
    emails,
    missNom,
    missApe,
    saldo_mayor_total: saldoAlto,
    yessica: y
      ? {
          plazo: y.plazo_semanas,
          prorroga: y.semanas_prorroga,
          total: resy.fin.montoTotalPagar,
          saldo: resy.saldo_pendiente,
          names: [
            y.primer_nombre,
            y.segundo_nombre,
            y.primer_apellido,
            y.segundo_apellido,
          ],
        }
      : null,
    salida: OUT,
  };
  const resumenPath = path.join(ROOT, 'Ajuste_carga_nombres_plazo_resumen.json');
  fs.writeFileSync(resumenPath, JSON.stringify(resumen, null, 2));
  console.log(JSON.stringify(resumen, null, 2));
}

main();
