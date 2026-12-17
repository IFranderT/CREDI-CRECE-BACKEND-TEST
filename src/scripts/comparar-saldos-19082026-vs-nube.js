/**
 * Compara Saldos 19082026.xlsx vs nube:
 *   - saldo_pendiente
 *   - dias_de_cobro
 *   - tasa global (archivo "Tasa Global" vs p.tasa_interes_aplicada)
 *
 * Solo revisión. Genera Excel de diferencias.
 *
 *   node src/scripts/comparar-saldos-19082026-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { resolverFrecuenciaCobro } = require('../utils/frecuenciaCobro');

const FILE = path.join(__dirname, '../../../Saldos 19082026.xlsx');
const OUT = path.join(__dirname, '../../../Comparacion_Saldos_19082026_vs_nube.xlsx');
const TOL_SALDO = 1.01;
const TOL_TASA = 0.005; // 0.5 puntos porcentuales en decimal (0.005 = 0.5%)

const money = (n) => Number(Number(n || 0).toFixed(2));
const normCed = (s) =>
  String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
const normNom = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function parseTasaGlobal(v) {
  if (v == null || v === '') return null;
  let n = Number(v);
  if (!Number.isFinite(n)) {
    const s = String(v).replace('%', '').trim().replace(',', '.');
    n = Number(s);
  }
  if (!Number.isFinite(n)) return null;
  // 15 o 0.15 → decimal 0.15
  if (n > 1) n = n / 100;
  return Number(n.toFixed(4));
}

function claveDias(raw, periodicidadHint = null) {
  const freq = resolverFrecuenciaCobro({
    dias_cobro: raw,
    dias_de_cobro: raw,
    periodicidad: periodicidadHint,
  });
  if (freq.tipo === 'DIAS_MES' || (freq.diasMes && freq.diasMes.length)) {
    return `MES:${(freq.diasMes || []).slice().sort((a, b) => a - b).join(',')}`;
  }
  const dias = (freq.diasParaAgenda || freq.dias || [])
    .map((d) => String(d).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .filter(Boolean)
    .sort();
  return dias.length ? `SEM:${dias.join('|')}` : 'VACIO';
}

function etiquetaDias(raw) {
  if (raw == null) return '';
  if (Array.isArray(raw)) return raw.join(', ');
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(p)) return p.join(', ');
  } catch {
    /* */
  }
  return String(raw);
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });

  const archivo = raw
    .map((r, i) => {
      const cedula = String(r.cedula || '').trim();
      const nombre = String(r.nombre_completo || '').trim();
      if (!cedula && !nombre) return null;
      const saldo = money(r[' saldo_pendiente'] ?? r.saldo_pendiente);
      const monto = money(r[' monto_desembolsado'] ?? r.monto_desembolsado);
      const tasa = parseTasaGlobal(r['Tasa Global'] ?? r.tasa_mensual ?? r.tasa_global);
      return {
        fila: i + 2,
        no: r.No,
        cedula,
        ced_key: normCed(cedula),
        nombre,
        nom_key: normNom(nombre),
        cobrador_arch: String(r.cobrador_email || '').trim(),
        monto,
        plazo: Number(r.plazo_semanas) || null,
        tasa_global: tasa,
        dias_raw: r.dias_cobro,
        dias_key: claveDias(r.dias_cobro),
        dias_lbl: etiquetaDias(r.dias_cobro),
        saldo,
        fecha_desembolso: r.fecha_desembolso,
      };
    })
    .filter(Boolean);

  const cloud = await query(`
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      c.cedula,
      c.cobrador_id,
      u.nombre_completo AS cobrador,
      p.id AS prestamo_id,
      p.estado,
      ROUND(p.saldo_pendiente, 2) AS saldo,
      ROUND(p.monto_desembolsado, 2) AS monto,
      ROUND(p.monto_total_pagar, 2) AS total,
      ROUND(p.tasa_interes_aplicada, 4) AS tasa,
      p.plazo_semanas AS plazo,
      p.dias_de_cobro,
      p.periodicidad,
      DATE_FORMAT(CONVERT_TZ(p.fecha_desembolso, '+00:00', '-06:00'), '%Y-%m-%d') AS fecha_desembolso,
      COALESCE((
        SELECT SUM(h.semanas_extra)
        FROM Historial_Prorrogas h
        WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
      ), 0) AS prorroga
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);

  const byCed = new Map();
  const byNom = new Map();
  const byNomBase = new Map(); // sin sufijo /2 HNA etc.
  for (const c of cloud) {
    const ck = normCed(c.cedula).replace(/\/2$/, '');
    if (ck) {
      if (!byCed.has(ck)) byCed.set(ck, []);
      byCed.get(ck).push(c);
    }
    const nk = normNom(c.nombre_completo);
    if (nk) {
      if (!byNom.has(nk)) byNom.set(nk, []);
      byNom.get(nk).push(c);
    }
    const base = nk
      .replace(/\s*\/\s*2\s*$/g, '')
      .replace(/\s+2\s*$/g, '')
      .replace(/\s+HNA\b.*$/g, '')
      .replace(/\s+HERMANA\b.*$/g, '')
      .trim();
    if (base) {
      if (!byNomBase.has(base)) byNomBase.set(base, []);
      byNomBase.get(base).push(c);
    }
  }

  const esHnaArch = (nombre) =>
    /\bHNA\b|\bHERMANA\b|\/\s*2|\(HNA\)|\(HERMANA\)/i.test(String(nombre || ''));
  const esHnaNube = (c) =>
    /\/\s*2\b|\bHNA\b|\bHERMANA\b/i.test(String(c.nombre_completo || '')) ||
    /\/2$/i.test(String(c.cedula || ''));

  const pick = (list, preferHna = null, saldoHint = null) => {
    if (!list || !list.length) return null;
    let cand = [...list];
    if (preferHna === true) {
      const h = cand.filter(esHnaNube);
      if (h.length) cand = h;
    } else if (preferHna === false) {
      const p = cand.filter((c) => !esHnaNube(c));
      if (p.length) cand = p;
    }
    if (saldoHint != null && cand.length > 1) {
      cand.sort(
        (a, b) => Math.abs(Number(a.saldo) - saldoHint) - Math.abs(Number(b.saldo) - saldoHint)
      );
      return cand[0];
    }
    if (cand.length === 1) return cand[0];
    return [...cand].sort((a, b) => Number(b.saldo) - Number(a.saldo))[0];
  };

  const detalle = [];
  const matchedIds = new Set();

  for (const a of archivo) {
    const wantHna = esHnaArch(a.nombre);
    let match = null;
    let matchVia = null;
    const cedBase = a.ced_key.replace(/\/2$/, '');

    if (cedBase && byCed.has(cedBase)) {
      match = pick(byCed.get(cedBase), wantHna, a.saldo);
      matchVia = 'cedula';
    }
    // Créditos hermana: preferir nombre base antes de quedarse con el principal por cédula
    if (wantHna || (match && Math.abs(Number(match.saldo) - a.saldo) > TOL_SALDO)) {
      const base = a.nom_key
        .replace(/\s*\/\s*2\s*$/g, '')
        .replace(/\s+2\s*$/g, '')
        .replace(/\s+HNA\b.*$/g, '')
        .replace(/\s+HERMANA\b.*$/g, '')
        .trim();
      if (base && byNomBase.has(base)) {
        const alt = pick(byNomBase.get(base), wantHna ? true : null, a.saldo);
        if (
          alt &&
          (!match || Math.abs(Number(alt.saldo) - a.saldo) <= Math.abs(Number(match.saldo) - a.saldo))
        ) {
          match = alt;
          matchVia = 'nombre_base';
        }
      }
    }
    if (!match && a.nom_key && byNom.has(a.nom_key)) {
      match = pick(byNom.get(a.nom_key), wantHna, a.saldo);
      matchVia = 'nombre';
    }
    if (!match) {
      const base = a.nom_key
        .replace(/\s*\/\s*2\s*$/g, '')
        .replace(/\s+2\s*$/g, '')
        .replace(/\s+HNA\b.*$/g, '')
        .replace(/\s+HERMANA\b.*$/g, '')
        .trim();
      if (base && byNomBase.has(base)) {
        match = pick(byNomBase.get(base), wantHna, a.saldo);
        matchVia = 'nombre_base';
      }
    }

    // Si el match deja saldo muy lejos, probar hermanos (mismo nombre/cédula base)
    if (match && Math.abs(Number(match.saldo) - a.saldo) > TOL_SALDO) {
      const base = a.nom_key
        .replace(/\s*\/\s*2\s*$/g, '')
        .replace(/\s+2\s*$/g, '')
        .replace(/\s+HNA\b.*$/g, '')
        .replace(/\s+HERMANA\b.*$/g, '')
        .trim();
      const altList = [];
      if (cedBase && byCed.has(cedBase)) altList.push(...byCed.get(cedBase));
      if (base && byNomBase.has(base)) altList.push(...byNomBase.get(base));
      // También buscar /2 por cédula con sufijo
      for (const [k, list] of byCed) {
        if (cedBase && (k === cedBase || k.startsWith(cedBase))) altList.push(...list);
      }
      const uniq = [...new Map(altList.map((x) => [x.prestamo_id, x])).values()];
      if (uniq.length > 1) {
        const closer = pick(uniq, null, a.saldo);
        if (
          closer &&
          Math.abs(Number(closer.saldo) - a.saldo) < Math.abs(Number(match.saldo) - a.saldo)
        ) {
          match = closer;
          matchVia = `${matchVia}+saldo`;
        }
      }
    }

    if (!match) {
      detalle.push({
        fila: a.fila,
        codigo: null,
        cedula: a.cedula,
        nombre_arch: a.nombre,
        match: 'NO_EN_NUBE',
        saldo_arch: a.saldo,
        saldo_nube: null,
        diff_saldo: null,
        ok_saldo: false,
        tasa_arch: a.tasa_global,
        tasa_nube: null,
        diff_tasa_pp: null,
        ok_tasa: false,
        dias_arch: a.dias_lbl,
        dias_nube: null,
        dias_key_arch: a.dias_key,
        dias_key_nube: null,
        ok_dias: false,
        plazo_arch: a.plazo,
        plazo_nube: null,
        prorroga_nube: null,
        cobrador_arch: a.cobrador_arch,
        cobrador_nube: null,
        ok_todo: false,
      });
      continue;
    }

    matchedIds.add(match.prestamo_id);
    const salN = money(match.saldo);
    const tasaN = Number(match.tasa);
    const diasKeyN = claveDias(match.dias_de_cobro, match.periodicidad);
    const okSaldo = Math.abs(a.saldo - salN) <= TOL_SALDO;
    const okTasa =
      a.tasa_global != null && Number.isFinite(tasaN)
        ? Math.abs(a.tasa_global - tasaN) <= TOL_TASA
        : a.tasa_global == null && !Number.isFinite(tasaN);
    const okDias = a.dias_key === diasKeyN || (a.dias_key === 'VACIO' && diasKeyN === 'VACIO');
    // tasa en puntos porcentuales de diferencia
    const diffTasaPp =
      a.tasa_global != null && Number.isFinite(tasaN)
        ? money((a.tasa_global - tasaN) * 100)
        : null;

    detalle.push({
      fila: a.fila,
      codigo: match.codigo,
      cedula: a.cedula || match.cedula,
      nombre_arch: a.nombre,
      nombre_nube: match.nombre_completo,
      match: matchVia,
      saldo_arch: a.saldo,
      saldo_nube: salN,
      diff_saldo: money(a.saldo - salN),
      ok_saldo: okSaldo,
      tasa_arch: a.tasa_global,
      tasa_arch_pct: a.tasa_global != null ? money(a.tasa_global * 100) : null,
      tasa_nube: tasaN,
      tasa_nube_pct: Number.isFinite(tasaN) ? money(tasaN * 100) : null,
      diff_tasa_pp: diffTasaPp,
      ok_tasa: okTasa,
      dias_arch: a.dias_lbl,
      dias_nube: etiquetaDias(match.dias_de_cobro),
      dias_key_arch: a.dias_key,
      dias_key_nube: diasKeyN,
      ok_dias: okDias,
      plazo_arch: a.plazo,
      plazo_nube: Number(match.plazo) || null,
      prorroga_nube: Number(match.prorroga) || 0,
      monto_arch: a.monto,
      monto_nube: money(match.monto),
      cobrador_arch: a.cobrador_arch,
      cobrador_nube: match.cobrador,
      ok_todo: okSaldo && okTasa && okDias,
    });
  }

  // Activos en nube no presentes en el archivo
  const soloNube = cloud
    .filter((c) => !matchedIds.has(c.prestamo_id))
    .map((c) => ({
      codigo: c.codigo,
      cedula: c.cedula,
      nombre: c.nombre_completo,
      saldo: money(c.saldo),
      tasa_pct: money(Number(c.tasa) * 100),
      dias: etiquetaDias(c.dias_de_cobro),
      plazo: Number(c.plazo),
      cobrador: c.cobrador,
    }));

  const diffSaldo = detalle.filter((d) => d.match !== 'NO_EN_NUBE' && !d.ok_saldo);
  const diffTasa = detalle.filter((d) => d.match !== 'NO_EN_NUBE' && !d.ok_tasa);
  const diffDias = detalle.filter((d) => d.match !== 'NO_EN_NUBE' && !d.ok_dias);
  const noMatch = detalle.filter((d) => d.match === 'NO_EN_NUBE');
  const matched = detalle.filter((d) => d.match !== 'NO_EN_NUBE');
  const okTodo = matched.filter((d) => d.ok_todo);

  const resumen = {
    archivo: FILE,
    filas_archivo: archivo.length,
    activos_nube: cloud.length,
    emparejados: matched.length,
    calzan_todo: okTodo.length,
    diff_saldo: diffSaldo.length,
    diff_tasa: diffTasa.length,
    diff_dias: diffDias.length,
    solo_archivo: noMatch.length,
    solo_nube: soloNube.length,
    suma_saldo_arch_matched: money(matched.reduce((s, d) => s + (d.saldo_arch || 0), 0)),
    suma_saldo_nube_matched: money(matched.reduce((s, d) => s + (d.saldo_nube || 0), 0)),
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Detalle');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(diffSaldo), 'Diff_Saldo');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(diffTasa), 'Diff_Tasa');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(diffDias), 'Diff_Dias');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(noMatch), 'Solo_archivo');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(soloNube), 'Solo_nube');
  XLSX.writeFile(outWb, OUT);

  // Consola compacta
  const top = (arr, n = 25) =>
    arr.slice(0, n).map((d) => ({
      codigo: d.codigo,
      nombre: d.nombre_arch || d.nombre,
      saldo_arch: d.saldo_arch,
      saldo_nube: d.saldo_nube,
      diff: d.diff_saldo,
      tasa_arch: d.tasa_arch_pct,
      tasa_nube: d.tasa_nube_pct,
      dias_arch: d.dias_arch,
      dias_nube: d.dias_nube,
    }));

  console.log(
    JSON.stringify(
      {
        resumen,
        sample_diff_saldo: top(diffSaldo),
        sample_diff_tasa: top(diffTasa),
        sample_diff_dias: top(diffDias),
        sample_solo_archivo: noMatch.slice(0, 15).map((d) => ({
          fila: d.fila,
          cedula: d.cedula,
          nombre: d.nombre_arch,
          saldo: d.saldo_arch,
        })),
        sample_solo_nube: soloNube.slice(0, 15),
        out: OUT,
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
