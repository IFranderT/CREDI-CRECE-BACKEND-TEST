/**
 * Auditoría 7+8 ago en cascada (saldo recorre los 2 días) + recibos renov/nuevos.
 * Solo lectura.
 *
 *   node src/scripts/auditar-7-8-cascada.js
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
const OUT = path.join(ROOT, 'Auditoria_7-8_cascada.xlsx');
const TOL = 1.01;
const TASA = 0.1;

/** Códigos nuevos (foto codigos nuevos.jpeg) */
const CODIGOS_NUEVOS = [
  { n: 273, codigo: 'CC-273', nombre: 'BETZABETH ALIOSKA BLANDON HERNADEZ' },
  { n: 274, codigo: 'CC-274', nombre: 'EVA DEL CARMEN ESPINOZA GUTIERREZ' },
  { n: 275, codigo: 'CC-275', nombre: 'ROSARIO ZAVALA ROMERO' },
  { n: 276, codigo: 'CC-276', nombre: 'JACQUELINE DEL CARMEN SANCHEZ' },
  { n: 277, codigo: 'CC-277', nombre: 'JADER JOSE QUINTERO AMADOR' },
];

/** Recibos carpeta creditos 7-8 nuevos (match forzado por form/auditoría) */
const RECIBOS = [
  { fecha: '2026-08-07', recibo: '001963', nombre: 'Johana Romero Olivas', monto: 8000, plazo: 11, tipo: 'RENOV', codigo: 'CC-133' },
  { fecha: '2026-08-07', recibo: '001964', nombre: 'Rosaura Cruz Peralta', monto: 5000, plazo: 7, tipo: 'RENOV', codigo: 'CC-11' },
  { fecha: '2026-08-07', recibo: '001967', nombre: 'Marling Castro Villagra /2', monto: 6500, plazo: 13, tipo: 'RENOV', codigo: 'CC-232' },
  { fecha: '2026-08-07', recibo: '001970', nombre: 'Sonia Martinez Meneses', monto: 6000, plazo: 12, tipo: 'RENOV', codigo: 'CC-8' },
  { fecha: '2026-08-07', recibo: '001971', nombre: 'Raul Rivera Gutierrez', monto: 6000, plazo: 7, tipo: 'RENOV', codigo: 'CC-19' },
  { fecha: '2026-08-07', recibo: '001972', nombre: 'Maria Lidia Ortiz Olivas', monto: 4000, plazo: 7, tipo: 'RENOV', codigo: 'CC-33' },
  { fecha: '2026-08-08', recibo: '001973', nombre: 'Katherine Acuna Lopez', monto: 10000, plazo: 9, tipo: 'RENOV', codigo: 'CC-44' },
  { fecha: '2026-08-08', recibo: '001974', nombre: 'Olivia Escalante Ortiz', monto: 23000, plazo: 9, tipo: 'RENOV', codigo: 'CC-138' },
  { fecha: '2026-08-07', recibo: '001965', nombre: 'Betzabeth Blandon', monto: 5000, plazo: 7, tipo: 'NUEVO', codigo: 'CC-273', cedula: '161-180797-1001V' },
  { fecha: '2026-08-07', recibo: '001966', nombre: 'Eva Espinoza Gutierrez', monto: 10000, plazo: 4, tipo: 'NUEVO', codigo: 'CC-274', cedula: '161-150260-0005A' },
  { fecha: '2026-08-07', recibo: '001968', nombre: 'Rosario Zavala Romero', monto: 3000, plazo: 8, tipo: 'NUEVO', codigo: 'CC-275', cedula: '161-070463-0006F' },
  { fecha: '2026-08-07', recibo: '001969', nombre: 'Jacqueline Sanchez', monto: 3000, plazo: 6, tipo: 'NUEVO', codigo: 'CC-276', cedula: '001-200380-0055F' },
  { fecha: '2026-08-08', recibo: '001975', nombre: 'Jader Quintero Amador', monto: 5000, plazo: 12, tipo: 'NUEVO', codigo: 'CC-277', cedula: '161-140806-1001N' },
];

const IDS_RENOV = new Set(
  RECIBOS.filter((r) => r.tipo === 'RENOV').map((r) => Number(String(r.codigo).replace(/\D/g, '')))
);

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
  if (n < 4) return { plazo_base: n, prorroga: 0, meses: n / 4 };
  const meses = Math.floor(n / 4);
  const plazo_base = meses * 4;
  return { plazo_base, prorroga: n - plazo_base, meses };
}

function totalSist(monto, plazo) {
  const { meses, plazo_base, prorroga } = splitPlazo(plazo);
  return { total: money(monto * (1 + TASA * meses)), meses, plazo_base, prorroga };
}

function loadForm(file, dia, label) {
  const wb = XLSX.readFile(file, { raw: true, cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  return rows
    .map((r, i) => ({
      dia,
      label,
      fila: i + 1,
      ts: r.Timestamp != null ? Number(r.Timestamp) : i,
      id_form: r['ID del Cliente'],
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0);
}

async function main() {
  const forms = FILES.flatMap((f) => loadForm(f.file, f.dia, f.label));
  // orden real: día ASC, timestamp ASC
  forms.sort((a, b) => (a.dia === b.dia ? a.ts - b.ts : a.dia.localeCompare(b.dia)));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_total_pagar,
           p.monto_desembolsado, p.fecha_desembolso, p.numero_recibo_fisico, p.renovacion_previa_id
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo', 'Pagado', 'Cerrado por Renovación')
    ORDER BY p.fecha_desembolso DESC
  `);

  const activos = new Map(); // code keys -> activo preferido
  for (const c of cloud) {
    if (c.estado !== 'Activo') continue;
    const keys = [String(c.codigo).toUpperCase()];
    const m = String(c.codigo).match(/(\d+)/);
    if (m) keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    for (const k of keys) {
      if (!activos.has(k)) activos.set(k, c);
    }
  }

  const resolve = (id) => {
    if (id == null || id === '') return null;
    const keys = [String(id).toUpperCase(), String(Number(id)), `CC-${Number(id)}`];
    for (const k of keys) if (activos.has(k)) return activos.get(k);
    return null;
  };

  // saldos simulados en cascada (empieza en saldo nube actual)
  const running = new Map(); // prestamo_id -> saldo
  const getSal = (prestamoId, seed) => {
    if (!running.has(prestamoId)) running.set(prestamoId, money(seed));
    return running.get(prestamoId);
  };
  const setSal = (prestamoId, v) => running.set(prestamoId, money(v));

  // ── Recibos enriquecidos ──
  const recibos = RECIBOS.map((r) => {
    const calc = totalSist(r.monto, r.plazo);
    if (r.tipo === 'RENOV') {
      const match = resolve(r.codigo.replace(/\D/g, ''));
      const saldoViejo = match ? money(match.saldo_pendiente) : null;
      return {
        ...r,
        cliente_nube: match ? match.nombre_completo : null,
        prestamo_id: match ? match.prestamo_id : null,
        saldo_viejo_nube: saldoViejo,
        pago_real_dia: saldoViejo, // cuenta como cobro del día
        efectivo_mano: saldoViejo != null ? money(r.monto - saldoViejo) : null,
        total_nuevo: calc.total,
        plazo_base: calc.plazo_base,
        prorroga: calc.prorroga,
        form_ids_no_doble: Number(String(r.codigo).replace(/\D/g, '')),
        ok: match != null && saldoViejo != null && saldoViejo > 0 && r.monto >= 0,
      };
    }
    const existe = resolve(r.codigo.replace(/\D/g, ''));
    return {
      ...r,
      cliente_nube: null,
      prestamo_id: null,
      saldo_viejo_nube: null,
      pago_real_dia: null,
      efectivo_mano: r.monto,
      total_nuevo: calc.total,
      plazo_base: calc.plazo_base,
      prorroga: calc.prorroga,
      form_ids_no_doble: null,
      ok: !existe,
      nota_nuevo: existe ? 'Código ya existe en nube' : 'Listo crear',
    };
  });

  // Aplicar renoves en el running ANTES de cobros de ese día? 
  // Orden del día real: cobros del form intermixed; renov cierra con pago=saldo.
  // Mejor: construimos timeline de eventos por día:
  //  1) todos los pagos form NO renov (orden ts)
  //  2) al evaluar fila renov form: se marca como "cubierta por renov" y se aplica pago=running al terminar renov
  // Para cascada de cobros form no-renov y verificacion:
  //  - fila renov: pago form debería ≈ running saldo, post 0; NO reducir running por form si luego renov usa same
  //  - al procesar renov del recibo del día: running del viejo → 0, y "nuevo" no entra en form cascade

  const detalle = [];
  let calzan = 0;
  let descuadres = 0;
  let renovFilas = 0;
  let sinMatch = 0;

  // Primero: aplicar mentalmente renovaciones en el momento de su día, intercalando
  // con pagos form del mismo día ordenados. Modelo simple y práctico:
  // - Recorremos form en orden
  // - Si id es renov: NO restar dos veces; check form post≈0 y pago≈saldo_pre; aplicar running=0 (pago real = saldo)
  // - Si no renov: restar pago y comparar form saldo

  // Track which renov codes already closed by form or will close
  const renovCerrada = new Set();

  for (const p of forms) {
    const idNum = p.id_form != null && p.id_form !== '' ? Number(p.id_form) : NaN;
    const match = Number.isFinite(idNum) ? resolve(idNum) : null;
    const esRenov = Number.isFinite(idNum) && IDS_RENOV.has(idNum);
    const reciboR = esRenov
      ? recibos.find((r) => r.tipo === 'RENOV' && Number(String(r.codigo).replace(/\D/g, '')) === idNum)
      : null;

    if (!match) {
      sinMatch += 1;
      detalle.push({
        ...p,
        codigo: null,
        calza: false,
        resultado: 'NO_EN_NUBE',
        saldo_pre_cascada: null,
        saldo_post_esp: null,
        saldo_correcto: null,
        es_renov: esRenov ? 'SI' : 'NO',
        nota: 'Sin Activo en nube',
      });
      continue;
    }

    const pre = getSal(match.prestamo_id, match.saldo_pendiente);
    const saldoForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;

    if (esRenov) {
      renovFilas += 1;
      // Pago real del día = todo el saldo (no el pago "parcial" del form si difiere)
      // Form suele poner pago = saldo y saldo post = 0
      const postEsp = 0;
      const pagoEsp = pre; // pago real que se registrará
      const calzaPago =
        Math.abs(p.pago - pre) <= TOL || Math.abs(p.pago - money(reciboR?.saldo_viejo_nube)) <= TOL;
      const calzaSaldo = saldoForm == null || saldoForm <= TOL;
      const calza = calzaPago && calzaSaldo;

      if (calza) calzan += 1;
      else descuadres += 1;

      setSal(match.prestamo_id, 0);
      renovCerrada.add(idNum);

      detalle.push({
        dia: p.dia,
        label: p.label,
        fila: p.fila,
        id_form: p.id_form,
        codigo: match.codigo,
        nombre_form: p.nombre,
        nombre_nube: match.nombre_completo,
        pago_form: p.pago,
        saldo_form: saldoForm,
        saldo_pre_cascada: pre,
        saldo_post_esp: postEsp,
        pago_real_a_registrar: pagoEsp,
        saldo_correcto: 0,
        es_renov: 'SI',
        recibo: reciboR ? reciboR.recibo : null,
        calza,
        resultado: calza ? 'OK_RENOV_CASCADA' : 'DESCUADRE_RENOV',
        accion: 'REGISTRAR_PAGO_SALDO_COMPLETO_Y_NUEVO_CREDITO',
        usuario: p.usuario,
        obs: p.obs,
        nota: calza
          ? `Renov: cobro real del día = ${pagoEsp} (cierra viejo). Efectivo mano = ${reciboR ? reciboR.efectivo_mano : '?'}`
          : `Form pago ${p.pago} vs saldo cascada ${pre}; form saldo ${saldoForm}`,
      });
      continue;
    }

    // cobro normal en cascada (puede ser 2º día del mismo cliente)
    const postEsp = money(Math.max(0, pre - p.pago));
    let calza = false;
    let resultado = '';
    let nota = '';

    if (saldoForm == null) {
      calza = true;
      resultado = 'OK_SIN_SALDO_FORM';
      nota = `post cascada ${postEsp}`;
    } else if (Math.abs(saldoForm - postEsp) <= TOL) {
      calza = true;
      resultado = 'OK_CASCADA';
      nota = `pre ${pre} − pago ${p.pago} = ${postEsp}`;
    } else if (saldoForm <= TOL && postEsp <= TOL) {
      calza = true;
      resultado = 'OK_LIQUIDACION';
      nota = 'Liquida';
    } else {
      calza = false;
      resultado = 'DESCUADRE';
      nota = `Form ${saldoForm} ≠ post cascada ${postEsp} (pre ${pre} − ${p.pago}). Dif ${money(saldoForm - postEsp)}`;
    }

    if (calza) calzan += 1;
    else descuadres += 1;

    setSal(match.prestamo_id, postEsp);

    detalle.push({
      dia: p.dia,
      label: p.label,
      fila: p.fila,
      id_form: p.id_form,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      pago_form: p.pago,
      saldo_form: saldoForm,
      saldo_pre_cascada: pre,
      saldo_post_esp: postEsp,
      pago_real_a_registrar: p.pago,
      saldo_correcto: postEsp,
      es_renov: 'NO',
      recibo: null,
      calza,
      resultado,
      accion: 'APLICAR_PAGO',
      usuario: p.usuario,
      obs: p.obs,
      nota,
    });
  }

  // Renovs en recibo sin fila form (raro) — avisar
  for (const r of recibos.filter((x) => x.tipo === 'RENOV')) {
    const id = Number(String(r.codigo).replace(/\D/g, ''));
    if (!renovCerrada.has(id)) {
      r.alerta_sin_form = 'Recibo renov sin fila form de liquidación en 7/8';
    } else {
      r.alerta_sin_form = null;
    }
  }

  // Pagos ya en nube esos días
  for (const f of FILES) {
    const { inicio, fin } = rangoDiaLocal(f.dia);
    const ya = await query(
      `SELECT pg.prestamo_id, COUNT(*) n, ROUND(SUM(pg.monto_pagado),2) total
       FROM Pagos pg WHERE pg.deleted_at IS NULL AND pg.fecha_pago>=? AND pg.fecha_pago<?
       GROUP BY pg.prestamo_id`,
      [inicio, fin]
    );
    const map = new Map(ya.map((x) => [x.prestamo_id, x]));
    for (const d of detalle) {
      if (d.dia !== f.dia || !d.codigo) continue;
      const m = resolve(d.id_form);
      if (!m) continue;
      const hit = map.get(m.prestamo_id);
      d.ya_en_nube_dia = hit ? `SI n=${hit.n} tot=${hit.total}` : 'NO';
    }
  }

  // Clientes con filas en ambos días
  const byCode = new Map();
  for (const d of detalle) {
    if (!d.codigo) continue;
    if (!byCode.has(d.codigo)) byCode.set(d.codigo, []);
    byCode.get(d.codigo).push(d);
  }
  const multiDia = [...byCode.entries()]
    .filter(([, arr]) => new Set(arr.map((a) => a.dia)).size > 1)
    .map(([codigo, arr]) => ({
      codigo,
      nombre: arr[0].nombre_nube || arr[0].nombre_form,
      eventos: arr
        .map(
          (a) =>
            `${a.label}: pago ${a.pago_form} pre ${a.saldo_pre_cascada}→post ${a.saldo_post_esp} formSaldo ${a.saldo_form} ${a.calza ? 'OK' : 'X'}`
        )
        .join(' | '),
      calzan_todos: arr.every((a) => a.calza),
    }));

  const desList = detalle.filter((d) => !d.calza);
  const sum7 = money(forms.filter((x) => x.dia === '2026-08-07').reduce((a, b) => a + b.pago, 0));
  const sum8 = money(forms.filter((x) => x.dia === '2026-08-08').reduce((a, b) => a + b.pago, 0));

  // totales cobro real al apply: form (no renov double) + renov saldo as real payment already in form usually
  // form sum includes renov liquidations - those ARE real day collections
  const cobroReal7 = money(
    detalle.filter((d) => d.dia === '2026-08-07').reduce((a, b) => a + (b.pago_real_a_registrar || 0), 0)
  );
  const cobroReal8 = money(
    detalle.filter((d) => d.dia === '2026-08-08').reduce((a, b) => a + (b.pago_real_a_registrar || 0), 0)
  );

  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet([
      {
        form_7_filas: forms.filter((x) => x.dia === '2026-08-07').length,
        form_7_suma: sum7,
        form_8_filas: forms.filter((x) => x.dia === '2026-08-08').length,
        form_8_suma: sum8,
        total_filas: detalle.length,
        calzan,
        descuadres,
        sin_match: sinMatch,
        filas_renov: renovFilas,
        ids_renov: [...IDS_RENOV].sort((a, b) => a - b).join(','),
        cobro_real_cascada_7: cobroReal7,
        cobro_real_cascada_8: cobroReal8,
        metodo: 'Cascada 7→8 desde saldo nube al 6-ago. Renov=pago real=saldo completo.',
      },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(detalle), 'Cobros_cascada');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(desList.length ? desList : [{ ok: 1, msg: 'Sin descuadres' }]),
    'Descuadres'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(multiDia.length ? multiDia : [{ msg: 'Nadie en ambos días' }]),
    'Clientes_ambos_dias'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(recibos), 'Recibos');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      CODIGOS_NUEVOS.map((c) => ({
        ...c,
        ya_en_nube: !!resolve(c.n),
      }))
    ),
    'Codigos_nuevos'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        resumen: {
          form_7: { filas: forms.filter((x) => x.dia === '2026-08-07').length, suma: sum7 },
          form_8: { filas: forms.filter((x) => x.dia === '2026-08-08').length, suma: sum8 },
          calzan,
          descuadres,
          sin_match: sinMatch,
          filas_renov: renovFilas,
          cobro_real_7: cobroReal7,
          cobro_real_8: cobroReal8,
        },
        descuadres: desList.map((d) => ({
          dia: d.dia,
          codigo: d.codigo,
          nombre: d.nombre_form,
          pago: d.pago_form,
          saldo_form: d.saldo_form,
          pre_cascada: d.saldo_pre_cascada,
          post_correcto: d.saldo_correcto,
          es_renov: d.es_renov,
          resultado: d.resultado,
          nota: d.nota,
        })),
        multi_dia: multiDia,
        renovs: recibos
          .filter((r) => r.tipo === 'RENOV')
          .map((r) => ({
            fecha: r.fecha,
            recibo: r.recibo,
            codigo: r.codigo,
            nombre: r.nombre,
            monto: r.monto,
            saldo_viejo: r.saldo_viejo_nube,
            pago_real_dia: r.pago_real_dia,
            efectivo: r.efectivo_mano,
            total_nuevo: r.total_nuevo,
            sin_form: r.alerta_sin_form,
          })),
        nuevos: recibos
          .filter((r) => r.tipo === 'NUEVO')
          .map((r) => ({
            fecha: r.fecha,
            recibo: r.recibo,
            codigo: r.codigo,
            nombre: r.nombre,
            monto: r.monto,
            total: r.total_nuevo,
            ok: r.ok,
          })),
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
