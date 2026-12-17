/**
 * Clientes que debían pagar el 17 (viernes) y/o 18 (sábado) de julio
 * según dias_cobro, y no tienen pago registrado esos días.
 */
const path = require('path');
const XLSX = require('xlsx');

const CARTERA = path.join(__dirname, '../../../Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');
const PAGOS = path.join(__dirname, '../../../pagos 17 y 18 de julio.xlsx');

const FECHA_17 = '2026-07-17';
const FECHA_18 = '2026-07-18';
const DIA_17 = 'VIERNES';
const DIA_18 = 'SABADO';

function parseDias(raw) {
  const s = String(raw || '').trim();
  if (!s) return { tipo: 'vacio', dias: [], raw: s };
  if (/\d+\s*y\s*\d+/i.test(s) || /cada\s*mes/i.test(s)) {
    return { tipo: 'mensual_quincenal', dias: [], raw: s };
  }
  const partes = s
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[,;|/]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const ok = new Set(['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO', 'DOMINGO']);
  return { tipo: 'semanal', dias: partes.filter((d) => ok.has(d)), raw: s };
}

function main() {
  const wbCart = XLSX.readFile(CARTERA, { raw: true });
  const rows = XLSX.utils.sheet_to_json(wbCart.Sheets.Cartera, { defval: '', raw: true });
  const pagos = XLSX.utils.sheet_to_json(
    XLSX.readFile(PAGOS, { cellDates: true, raw: true }).Sheets['Respuestas de formulario 1'],
    { defval: '', raw: true }
  );

  const pagosPorCliente = new Map();
  const montoPorClienteDia = new Map();
  for (const p of pagos) {
    const id = Number(p['ID del Cliente']);
    const day = new Date(p.Timestamp).toISOString().slice(0, 10);
    const monto = Number(p['Pago: ']) || 0;
    if (!pagosPorCliente.has(id)) pagosPorCliente.set(id, new Set());
    pagosPorCliente.get(id).add(day);
    const k = `${id}|${day}`;
    montoPorClienteDia.set(k, (montoPorClienteDia.get(k) || 0) + monto);
  }

  const noPagaron = [];
  let debia17 = 0;
  let debia18 = 0;
  let falt17 = 0;
  let falt18 = 0;
  let siPagaron = 0;
  let exclMensual = 0;
  let exclCancel = 0;

  for (const r of rows) {
    const no = Number(r.No);
    const estado = String(r.estado_credito || 'Activo');
    const saldo = Number(r.saldo_pendiente) || 0;
    const diasInfo = parseDias(r.dias_cobro);
    const pagoSet = pagosPorCliente.get(no) || new Set();

    if (estado === 'Cancelado' || saldo <= 0) {
      exclCancel += 1;
      continue;
    }
    if (diasInfo.tipo === 'mensual_quincenal') {
      exclMensual += 1;
      continue;
    }
    if (diasInfo.tipo === 'vacio' || !diasInfo.dias.length) continue;

    const toca17 = diasInfo.dias.includes(DIA_17);
    const toca18 = diasInfo.dias.includes(DIA_18);
    if (!toca17 && !toca18) continue;

    const pago17 = pagoSet.has(FECHA_17);
    const pago18 = pagoSet.has(FECHA_18);
    const diasDebia = [];
    const diasFalto = [];
    if (toca17) {
      debia17 += 1;
      diasDebia.push(FECHA_17);
      if (!pago17) {
        falt17 += 1;
        diasFalto.push(FECHA_17);
      }
    }
    if (toca18) {
      debia18 += 1;
      diasDebia.push(FECHA_18);
      if (!pago18) {
        falt18 += 1;
        diasFalto.push(FECHA_18);
      }
    }

    if (!diasFalto.length) {
      siPagaron += 1;
      continue;
    }

    noPagaron.push({
      No: no,
      nombre_completo: r.nombre_completo,
      cobrador: r.cobrador_email,
      dias_cobro: r.dias_cobro,
      dias_que_debia: diasDebia.join(', '),
      dias_sin_pago: diasFalto.join(', '),
      pago_17: pago17 ? montoPorClienteDia.get(`${no}|${FECHA_17}`) || 0 : 0,
      pago_18: pago18 ? montoPorClienteDia.get(`${no}|${FECHA_18}`) || 0 : 0,
      saldo_pendiente: saldo,
      monto_pagado_17_18: Number(r.monto_pagado_17_18) || 0,
      telefono: r.telefono,
      direccion: r.direccion,
      Observaciones: r.Observaciones,
      motivo_prorroga: r.motivo_prorroga || '',
      semanas_prorroga: r.semanas_prorroga || 0,
      estado_credito: estado,
    });
  }

  noPagaron.sort(
    (a, b) => String(a.cobrador).localeCompare(String(b.cobrador)) || a.No - b.No
  );

  const porCobr = {};
  for (const x of noPagaron) {
    const c = String(x.cobrador || 'sin_cobrador');
    if (!porCobr[c]) porCobr[c] = { n: 0, saldo: 0 };
    porCobr[c].n += 1;
    porCobr[c].saldo += Number(x.saldo_pendiente) || 0;
  }

  const keepSheets = {};
  for (const name of wbCart.SheetNames) {
    if (name === 'Sin_pago_17_18') continue;
    keepSheets[name] = XLSX.utils.sheet_to_json(wbCart.Sheets[name], { defval: '', raw: true });
  }
  const outWb = XLSX.utils.book_new();
  for (const name of Object.keys(keepSheets)) {
    XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(keepSheets[name]), name);
  }
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(noPagaron), 'Sin_pago_17_18');
  XLSX.writeFile(outWb, CARTERA);

  console.log(
    JSON.stringify(
      {
        regla: '17=VIERNES, 18=SABADO; excluye cancelados/saldo0 y cobro 15y30',
        debia_viernes_17: debia17,
        debia_sabado_18: debia18,
        faltaron_viernes_17: falt17,
        faltaron_sabado_18: falt18,
        clientes_sin_pago_en_dia_debido: noPagaron.length,
        clientes_que_debian_y_pagaron: siPagaron,
        excluidos_mensual_quincenal: exclMensual,
        excluidos_cancelados_o_saldo0: exclCancel,
        por_cobrador: porCobr,
      },
      null,
      2
    )
  );

  console.log('\nSin pago (muestra 20):');
  for (const x of noPagaron.slice(0, 20)) {
    console.log(
      x.No,
      x.cobrador,
      'falto',
      x.dias_sin_pago,
      String(x.nombre_completo).slice(0, 30),
      'saldo',
      x.saldo_pendiente
    );
  }
}

main();
