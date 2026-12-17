/**
 * Auditoría solo lectura: 7-8-26.xlsx + 8-8-26.xlsx + recibos en
 * "creditos 7-8 nuevos" vs saldos/prestamos en nube.
 * Renovaciones: pago del día del form NO cierra el viejo (se simula saldo).
 * Códigos nuevos (imagen codigos nuevos.jpeg): 273–277.
 *
 *   node src/scripts/auditar-7-8-y-8-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const ROOT = path.join(__dirname, '../../..');
const FILES = [
  { file: path.join(ROOT, '7-8-26.xlsx'), dia: '2026-08-07', label: '7-ago' },
  { file: path.join(ROOT, '8-8-26.xlsx'), dia: '2026-08-08', label: '8-ago' },
];
const OUT = path.join(ROOT, 'Auditoria_7-8_y_8-8-26.xlsx');
const TOL = 1.01;
const TASA_MENSUAL = 0.1;

/** Códigos nuevos (foto codigos nuevos.jpeg) */
const CODIGOS_NUEVOS = [
  { codigo_num: 273, codigo: 'CC-273', nombre: 'BETZABETH ALIOSKA BLANDON HERNADEZ' },
  { codigo_num: 274, codigo: 'CC-274', nombre: 'EVA DEL CARMEN ESPINOZA GUTIERREZ' },
  { codigo_num: 275, codigo: 'CC-275', nombre: 'ROSARIO ZAVALA ROMERO' },
  { codigo_num: 276, codigo: 'CC-276', nombre: 'JACQUELINE DEL CARMEN SANCHEZ' },
  { codigo_num: 277, codigo: 'CC-277', nombre: 'JADER JOSE QUINTERO AMADOR' },
];

/**
 * Recibos físicos (carpeta creditos 7-8 nuevos).
 * tipo se resuelve vs nube: si hay Activo con mismo nombre → renovación; si código nuevo → nuevo.
 */
/**
 * Recibos clasificados a mano (match por cédula / form ID / nombre exacto).
 * codigo_renov = crédito viejo a cerrar con pago simulado.
 * codigo_forzado = cliente NUEVO (foto codigos nuevos).
 */
const RECIBOS = [
  // 7 ago — renovaciones
  {
    fecha: '2026-08-07',
    recibo: '001963',
    nombre: 'Johana Romero Olivas',
    monto: 8000,
    plazo: 11,
    cedula: '161-101079-0006P',
    pct_papel: 25,
    img: 'IMG-20260807-WA0040.jpg',
    codigo_renov: 'CC-133', // form id=133 pago 2880 (NO CC-107 Karelia)
  },
  {
    fecha: '2026-08-07',
    recibo: '001964',
    nombre: 'Rosa Aura Cruz Peralta',
    monto: 5000,
    plazo: 7,
    cedula: null,
    pct_papel: 15,
    img: 'IMG-20260807-WA0041.jpg',
    codigo_renov: 'CC-11', // Rosaura Cruz Peralta
  },
  {
    fecha: '2026-08-07',
    recibo: '001967',
    nombre: 'Marling Jessenia Castro Villagra',
    monto: 6500,
    plazo: 13,
    cedula: null,
    pct_papel: 30,
    img: 'IMG-20260807-WA0044.jpg',
    codigo_renov: 'CC-232', // form id=232 pago 2250; existe también CC-30
  },
  {
    fecha: '2026-08-07',
    recibo: '001970',
    nombre: 'Sonia Maria Martinez Meneses',
    monto: 6000,
    plazo: 12,
    cedula: '762-280383-0007X',
    pct_papel: 30,
    img: 'IMG-20260807-WA0047.jpg',
    codigo_renov: 'CC-8',
  },
  {
    fecha: '2026-08-07',
    recibo: '001971',
    nombre: 'Raul Ramon Rivera Gutierrez',
    monto: 6000,
    plazo: 7,
    cedula: '401-231241-0003H',
    pct_papel: 15,
    img: 'IMG-20260807-WA0048.jpg',
    codigo_renov: 'CC-19',
  },
  {
    fecha: '2026-08-07',
    recibo: '001972',
    nombre: 'Maria Lidia Ortiz Olivas',
    monto: 4000,
    plazo: 7,
    cedula: '243-030851-0002K',
    pct_papel: 15,
    img: 'IMG-20260807-WA0049.jpg',
    codigo_renov: 'CC-33',
  },
  // 7 ago — clientes nuevos (codigos 273–276)
  {
    fecha: '2026-08-07',
    recibo: '001965',
    nombre: 'Betzabeth Alioska Blandon Hernandez',
    monto: 5000,
    plazo: 7,
    cedula: '161-180797-1001V',
    pct_papel: 15,
    img: 'IMG-20260807-WA0042.jpg',
    codigo_forzado: 'CC-273',
  },
  {
    fecha: '2026-08-07',
    recibo: '001966',
    nombre: 'Eva del Carmen Espinoza Gutierrez',
    monto: 10000,
    plazo: 4,
    cedula: '161-150260-0005A',
    pct_papel: 10,
    img: 'IMG-20260807-WA0043.jpg',
    codigo_forzado: 'CC-274',
  },
  {
    fecha: '2026-08-07',
    recibo: '001968',
    nombre: 'Rosario Zavala Romero',
    monto: 3000,
    plazo: 8,
    cedula: '161-070463-0006F',
    pct_papel: 20,
    img: 'IMG-20260807-WA0045.jpg',
    codigo_forzado: 'CC-275',
  },
  {
    fecha: '2026-08-07',
    recibo: '001969',
    nombre: 'Jacqueline del Carmen Sanchez',
    monto: 3000,
    plazo: 6,
    cedula: '001-200380-0055F',
    pct_papel: 15,
    img: 'IMG-20260807-WA0046.jpg',
    codigo_forzado: 'CC-276',
  },
  // 8 ago
  {
    fecha: '2026-08-08',
    recibo: '001973',
    nombre: 'Katherine Julieth Acuna Lopez',
    monto: 10000,
    plazo: 9,
    cedula: '489-230697-1000D',
    pct_papel: 20,
    img: 'IMG-20260808-WA0003.jpg',
    codigo_renov: 'CC-44', // Kathering Julieth Acuña Lopez
  },
  {
    fecha: '2026-08-08',
    recibo: '001974',
    nombre: 'Olivia Escalante Ortiz',
    monto: 23000,
    plazo: 9,
    cedula: null,
    pct_papel: 20,
    img: 'IMG-20260808-WA0004.jpg',
    codigo_renov: 'CC-138',
  },
  {
    fecha: '2026-08-08',
    recibo: '001975',
    nombre: 'Jader Jose Quintero Amador',
    monto: 5000,
    plazo: 12,
    cedula: '161-140806-1001N',
    pct_papel: 30,
    img: 'IMG-20260808-WA0005.jpg',
    codigo_forzado: 'CC-277',
  },
];

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function splitPlazo(plazoTotal) {
  const n = Math.max(1, Math.floor(Number(plazoTotal) || 1));
  if (n < 4) return { plazo_base: n, semanas_prorroga: 0, meses: n / 4 };
  const meses = Math.floor(n / 4);
  const plazo_base = meses * 4;
  return { plazo_base, semanas_prorroga: n - plazo_base, meses };
}

function totalSistema(monto, plazo) {
  const { meses, plazo_base, semanas_prorroga } = splitPlazo(plazo);
  const total = money(monto * (1 + TASA_MENSUAL * meses));
  return { total, meses, plazo_base, semanas_prorroga };
}

function nameTokensMatch(a, b) {
  const ta = norm(a).split(' ').filter((t) => t.length > 2);
  const tb = new Set(norm(b).split(' ').filter((t) => t.length > 2));
  if (!ta.length || !tb.size) return false;
  const hits = ta.filter((t) => tb.has(t)).length;
  return hits >= Math.min(2, ta.length) && hits / ta.length >= 0.5;
}

function pickId(r) {
  return r['ID del Cliente'] ?? r['ID del cliente'] ?? r.ID ?? null;
}

function loadForm(file, dia, label) {
  const wb = XLSX.readFile(file, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  return rows
    .map((r, i) => ({
      dia,
      label,
      fila: i + 1,
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: pickId(r),
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0 || (p.nombre && p.nombre.length > 1));
}

async function main() {
  const forms = FILES.flatMap((f) => loadForm(f.file, f.dia, f.label));

  const cloud = await query(`
    SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.monto_desembolsado,
           p.estado, p.fecha_desembolso, p.numero_recibo_fisico, p.renovacion_previa_id,
           p.plazo_semanas
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo', 'Pagado', 'Cerrado por Renovación')
    ORDER BY p.fecha_desembolso DESC
  `);

  const byCodigo = new Map();
  const activosByName = [];
  for (const c of cloud) {
    const push = (k) => {
      const prev = byCodigo.get(k);
      if (!prev || (prev.estado !== 'Activo' && c.estado === 'Activo')) byCodigo.set(k, c);
      if (!prev && c.estado === 'Activo') byCodigo.set(k, c);
      if (c.estado === 'Activo' && (!prev || prev.estado !== 'Activo')) byCodigo.set(k, c);
      else if (!prev) byCodigo.set(k, c);
    };
    // Prefer Activo for code lookup
    const keys = [String(c.codigo).toUpperCase()];
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    }
    for (const k of keys) {
      const prev = byCodigo.get(k);
      if (!prev) byCodigo.set(k, c);
      else if (prev.estado !== 'Activo' && c.estado === 'Activo') byCodigo.set(k, c);
    }
    if (c.estado === 'Activo') activosByName.push(c);
  }

  const resolveCodigo = (id) => {
    if (id == null || id === '') return null;
    const keys = [String(id).toUpperCase(), String(Number(id)), `CC-${Number(id)}`];
    for (const k of keys) if (byCodigo.has(k)) return byCodigo.get(k);
    return null;
  };

  const findActivoByName = (nombre) => {
    const exact = activosByName.find((c) => norm(c.nombre_completo) === norm(nombre));
    if (exact) return exact;
    return activosByName.find((c) => nameTokensMatch(nombre, c.nombre_completo)) || null;
  };

  // ── Clasificar recibos ──
  const recibosClasificados = RECIBOS.map((r) => {
    const calc = totalSistema(r.monto, r.plazo);
    let tipo = 'DESCONOCIDO';
    let match = null;
    let codigo_asignado = r.codigo_forzado || r.codigo_renov || null;

    if (r.codigo_forzado) {
      tipo = 'NUEVO';
      match = resolveCodigo(r.codigo_forzado.replace(/\D/g, ''));
    } else if (r.codigo_renov) {
      tipo = 'RENOVACION';
      match = resolveCodigo(r.codigo_renov.replace(/\D/g, ''));
      codigo_asignado = r.codigo_renov;
      if (!match) {
        tipo = 'RENOVACION_SIN_ACTIVO';
      }
    } else {
      match = findActivoByName(r.nombre);
      if (match) {
        tipo = 'RENOVACION';
        codigo_asignado = match.codigo;
      } else {
        tipo = 'RENOVACION_O_NUEVO_SIN_MATCH';
      }
    }

    const saldo_pre = match && match.estado === 'Activo' ? money(match.saldo_pendiente) : null;
    const efectivo_neto =
      tipo === 'RENOVACION' && saldo_pre != null ? money(r.monto - saldo_pre) : r.monto;

    // Fila form que podría ser pago del mismo día (no aplicar como cobro si renov)
    const formHits = forms.filter(
      (f) =>
        (match &&
          (String(f.id_form) === String(match.codigo).replace(/\D/g, '') ||
            Number(f.id_form) === Number(String(match.codigo).match(/\d+/)?.[0]))) ||
        nameTokensMatch(f.nombre, r.nombre) ||
        norm(f.nombre) === norm(r.nombre)
    );

    return {
      ...r,
      tipo,
      codigo_asignado,
      cliente_nube: match ? match.nombre_completo : null,
      prestamo_id_viejo: match && tipo === 'RENOVACION' ? match.prestamo_id : null,
      saldo_viejo_nube: saldo_pre,
      efectivo_mano: tipo === 'RENOVACION' ? efectivo_neto : r.monto,
      pago_simulado_saldo: tipo === 'RENOVACION' ? saldo_pre : null,
      total_nuevo_sistema: calc.total,
      plazo_base: calc.plazo_base,
      semanas_prorroga: calc.semanas_prorroga,
      meses_interes: calc.meses,
      interes_papel_pct: r.pct_papel,
      interes_sistema_pct: money(TASA_MENSUAL * calc.meses * 100),
      en_form_mismo_dia: formHits.length
        ? formHits.map((h) => `${h.label} id=${h.id_form} pago=${h.pago} saldo=${h.saldo_form}`).join(' | ')
        : null,
      form_filas_excluir_si_aplicar: formHits.map((h) => ({
        dia: h.dia,
        id: h.id_form,
        pago: h.pago,
        fila: h.fila,
      })),
      ya_en_nube_recibo: cloud.some(
        (c) =>
          String(c.numero_recibo_fisico || '').replace(/\D/g, '') ===
          String(r.recibo).replace(/\D/g, '')
      ),
      nota:
        tipo === 'RENOVACION'
          ? `Simular pago ${saldo_pre} del crédito viejo; efectivo = ${r.monto} − ${saldo_pre} = ${efectivo_neto}. NO aplicar fila form de liquidación como segundo pago.`
          : tipo === 'NUEVO'
            ? `Cliente nuevo con código forzado ${r.codigo_forzado}. Crear cliente+préstamo.`
            : 'No se halló activo: revisar si es renovación con nombre distinto o crédito nuevo sin código en foto.',
    };
  });

  // IDs de renovación a excluir del apply de cobros form
  const idsRenovExcluir = new Set();
  for (const r of recibosClasificados) {
    if (r.tipo !== 'RENOVACION' || !r.codigo_asignado) continue;
    const m = String(r.codigo_asignado).match(/(\d+)/);
    if (m) idsRenovExcluir.add(Number(m[1]));
  }

  // ── Auditoría de cobros form ──
  const detallePagos = [];
  let calzan = 0;
  let descuadres = 0;
  let sinMatch = 0;
  let esRenovForm = 0;

  for (const p of forms) {
    const idNum = p.id_form != null && p.id_form !== '' ? Number(p.id_form) : NaN;
    const match =
      (Number.isFinite(idNum) ? resolveCodigo(idNum) : null) || findActivoByName(p.nombre);
    const esRenov = Number.isFinite(idNum) && idsRenovExcluir.has(idNum);

    if (!match) {
      sinMatch += 1;
      detallePagos.push({
        ...p,
        codigo: null,
        prestamo_id: null,
        saldo_nube_pre: null,
        saldo_nube_post_esp: null,
        es_renov_recibo: esRenov ? 'SI' : 'NO',
        calza_saldo: false,
        resultado: 'NO_EN_NUBE',
        saldo_correcto_nube: null,
        accion_si_aplicar: 'REVISAR',
        nota: 'Sin préstamo activo en nube',
      });
      continue;
    }

    const saldoPre = money(match.saldo_pendiente);
    const saldoPostEsp = money(Math.max(0, saldoPre - p.pago));
    const saldoForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;

    let calza = false;
    let resultado = '';
    let nota = '';
    let accion = 'APLICAR_PAGO';

    if (esRenov) {
      esRenovForm += 1;
      calza = true; // se valida vía recibo; form solo liquida viejo
      resultado = 'RENOV_NO_APLICAR_FILA';
      accion = 'EXCLUIR_FILA_SIMULAR_SALDO_RECIBO';
      nota = `Renovación: pago form ${p.pago} NO aplicar. Simular saldo nube ${saldoPre}. Saldo form ${saldoForm} es residual del viejo.`;
      calzan += 1;
    } else if (saldoForm == null) {
      calza = true;
      resultado = 'OK_SIN_SALDO_FORM';
      nota = `Post-esp ${saldoPostEsp}`;
      calzan += 1;
    } else if (Math.abs(saldoForm - saldoPostEsp) <= TOL) {
      calza = true;
      resultado = 'OK_CALZA';
      nota = 'saldo_form ≈ nube − pago';
      calzan += 1;
    } else if (saldoForm <= TOL && saldoPostEsp <= TOL) {
      calza = true;
      resultado = 'OK_LIQUIDACION';
      nota = 'Liquidación';
      calzan += 1;
    } else if (Math.abs(saldoForm - saldoPre) <= TOL) {
      // a veces mandan saldo pre en vez de post
      calza = false;
      resultado = 'SALDO_FORM_ES_PRE_PAGO';
      nota = `Form saldo ${saldoForm} = pre; post correcto ${saldoPostEsp}`;
      descuadres += 1;
    } else {
      calza = false;
      resultado = 'DESCUADRE_SALDO';
      nota = `Form ${saldoForm}; esperado post ${saldoPostEsp} (pre ${saldoPre} − pago ${p.pago})`;
      descuadres += 1;
    }

    // pagos ya en nube ese día?
    const { inicio, fin } = rangoDiaLocal(p.dia);
    // defer bulk query later — mark for now
    detallePagos.push({
      dia: p.dia,
      label: p.label,
      fila: p.fila,
      id_form: p.id_form,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      pago: p.pago,
      saldo_form: saldoForm,
      saldo_nube_pre: saldoPre,
      saldo_nube_post_esp: saldoPostEsp,
      prestamo_id: match.prestamo_id,
      es_renov_recibo: esRenov ? 'SI' : 'NO',
      calza_saldo: calza,
      resultado,
      saldo_correcto_nube: esRenov ? saldoPre : saldoPostEsp,
      accion_si_aplicar: accion,
      usuario: p.usuario,
      obs: p.obs,
      nota,
    });
  }

  // pagos ya registrados por día
  for (const f of FILES) {
    const { inicio, fin } = rangoDiaLocal(f.dia);
    const ya = await query(
      `SELECT pg.prestamo_id, COUNT(*) AS n, ROUND(SUM(pg.monto_pagado),2) AS total
       FROM Pagos pg
       WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       GROUP BY pg.prestamo_id`,
      [inicio, fin]
    );
    const mapYa = new Map(ya.map((x) => [x.prestamo_id, x]));
    for (const d of detallePagos) {
      if (d.dia !== f.dia || !d.prestamo_id) continue;
      const hit = mapYa.get(d.prestamo_id);
      d.ya_pago_ese_dia = hit ? `SI n=${hit.n} total=${hit.total}` : 'NO';
      if (hit && d.accion_si_aplicar === 'APLICAR_PAGO') {
        d.accion_si_aplicar = 'YA_REGISTRADO_NO_REPETIR';
        d.nota = (d.nota || '') + ' | Ya hay pago ese día en nube';
      }
    }
  }

  // ── totales form ──
  const sum7 = money(forms.filter((x) => x.dia === '2026-08-07').reduce((a, b) => a + b.pago, 0));
  const sum8 = money(forms.filter((x) => x.dia === '2026-08-08').reduce((a, b) => a + b.pago, 0));
  const n7 = forms.filter((x) => x.dia === '2026-08-07').length;
  const n8 = forms.filter((x) => x.dia === '2026-08-08').length;

  const renovs = recibosClasificados.filter((r) => r.tipo === 'RENOVACION');
  const nuevos = recibosClasificados.filter((r) => r.tipo === 'NUEVO');
  const sinClas = recibosClasificados.filter((r) => r.tipo === 'RENOVACION_O_NUEVO_SIN_MATCH');

  const descuadreList = detallePagos.filter((d) => !d.calza_saldo && d.resultado !== 'RENOV_NO_APLICAR_FILA');
  const okList = detallePagos.filter((d) => d.calza_saldo);

  // códigos nuevos: ¿ya existen?
  const codigosNuevosCheck = CODIGOS_NUEVOS.map((c) => {
    const hit = resolveCodigo(c.codigo_num);
    return {
      ...c,
      ya_existe_nube: !!hit,
      estado: hit ? hit.estado : null,
      saldo: hit ? money(hit.saldo_pendiente) : null,
      nombre_nube: hit ? hit.nombre_completo : null,
    };
  });

  // Excel
  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet([
      {
        form_7_filas: n7,
        form_7_suma_pagos: sum7,
        form_8_filas: n8,
        form_8_suma_pagos: sum8,
        form_total_filas: forms.length,
        form_total_suma: money(sum7 + sum8),
        pagos_calzan_saldo: calzan,
        pagos_descuadre: descuadres,
        pagos_sin_match: sinMatch,
        filas_form_renov_excluir: esRenovForm,
        recibos_total: RECIBOS.length,
        recibos_renovacion: renovs.length,
        recibos_nuevo: nuevos.length,
        recibos_sin_clasificar: sinClas.length,
        ids_renov_excluir: [...idsRenovExcluir].sort((a, b) => a - b).join(','),
        nota:
          'Interés sistema 10%/mes · 4 sem=1 mes (no se usa el % del papel salvo referencia). Renov: simular pago = saldo_viejo.',
      },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(detallePagos), 'Cobros_form');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(descuadreList.length ? descuadreList : [{ ok: 1, msg: 'Ningún descuadre de saldo form' }]),
    'Descuadres_form'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(recibosClasificados), 'Recibos_renov_nuevo');
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(codigosNuevosCheck), 'Codigos_nuevos');
  XLSX.writeFile(xwb, OUT);

  const consoleOut = {
    resumen: {
      form_7: { filas: n7, suma: sum7 },
      form_8: { filas: n8, suma: sum8 },
      calzan_saldo: calzan,
      descuadres_saldo: descuadres,
      sin_match: sinMatch,
      filas_renov_a_excluir: esRenovForm,
      ids_renov_excluir: [...idsRenovExcluir].sort((a, b) => a - b),
    },
    descuadres: descuadreList.map((d) => ({
      dia: d.dia,
      codigo: d.codigo,
      nombre: d.nombre_form,
      pago: d.pago,
      saldo_form: d.saldo_form,
      saldo_nube_pre: d.saldo_nube_pre,
      saldo_correcto_post: d.saldo_correcto_nube,
      resultado: d.resultado,
      nota: d.nota,
      obs: d.obs,
    })),
    recibos: recibosClasificados.map((r) => ({
      fecha: r.fecha,
      recibo: r.recibo,
      nombre: r.nombre,
      monto: r.monto,
      plazo: r.plazo,
      tipo: r.tipo,
      codigo: r.codigo_asignado,
      saldo_viejo: r.saldo_viejo_nube,
      pago_simulado: r.pago_simulado_saldo,
      efectivo_mano: r.efectivo_mano,
      total_nuevo_sist: r.total_nuevo_sistema,
      base_prorroga: `${r.plazo_base}+${r.semanas_prorroga}`,
      en_form: r.en_form_mismo_dia,
      ya_recibo_nube: r.ya_en_nube_recibo,
    })),
    codigos_nuevos: codigosNuevosCheck,
    excel: OUT,
  };

  console.log(JSON.stringify(consoleOut, null, 2));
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
