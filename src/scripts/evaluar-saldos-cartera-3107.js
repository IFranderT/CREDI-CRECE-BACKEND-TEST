/**
 * Evalúa Saldos de Cartera 31072026 para carga inicial (sin importar a TiDB).
 * node src/scripts/evaluar-saldos-cartera-3107.js
 */
const path = require('path');
const XLSX = require('xlsx');
const {
  parseTasaMensualInput,
  calcularCuotaYDistribucion,
} = require('../utils/finanzasNube');
const { validarCedula } = require('../utils/cedulaNic');

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, 'Saldos de Cartera 31072026.xlsx');
const FILE_ALT = path.join(ROOT, 'historico-excel', 'Saldos de Cartera 31072026.xlsx');
const fs = require('fs');
const file = fs.existsSync(FILE) ? FILE : FILE_ALT;

function money(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/C\$/gi, '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** dd-mm-yyyy o d-m-yyyy (formato del archivo de desembolso) */
function fechaDMY(v) {
  const s = String(v || '').trim();
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (!m) return null;
  let d = +m[1];
  let mo = +m[2];
  let y = +m[3];
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** m/d/yy (fecha_ultimo_abono del Excel) */
function fechaMDY(v) {
  const s = String(v || '').trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return fechaDMY(v);
  let mo = +m[1];
  let d = +m[2];
  let y = +m[3];
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function getKey(row, name) {
  const n = name.toLowerCase();
  const k = Object.keys(row).find((x) => x.trim().toLowerCase().replace(/\s+/g, '_') === n);
  return k ? row[k] : row[name];
}

function main() {
  if (!fs.existsSync(file)) {
    console.error('No se encontró el archivo:', FILE);
    process.exit(1);
  }
  console.log('Archivo:', file);
  const wb = XLSX.readFile(file, { cellDates: true, raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });

  let sumaDes = 0;
  let sumaSal = 0;
  let sumaPag = 0;
  let sumaTot = 0;
  const descuadres = [];
  const saldoGt = [];
  const faltantes = [];
  const digitosCed = [];
  const byCob = { 1: [], 2: [] };
  const nos = [];
  const cedMap = new Map();
  const nomMap = new Map();
  let saldoCero = 0;
  let sinGps = 0;
  let sinOrden = 0;
  let sinDir = 0;
  let sinTel = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const mon = money(getKey(r, 'monto_desembolsado'));
    const sal = money(getKey(r, 'saldo_pendiente'));
    const pag = money(getKey(r, 'monto_pagado_historico'));
    const tasa = parseTasaMensualInput(r.tasa_mensual);
    const plazo = Number(r.plazo_semanas);
    const fd = fechaDMY(r.fecha_desembolso);
    const fa = fechaMDY(r.fecha_ultimo_abono);
    const ced = String(r.cedula || '')
      .replace(/\s/g, '')
      .trim();
    const nombre = String(r.nombre_completo || '').trim();
    const no = Number(r.No) || 0;
    nos.push(no);
    if (nombre) nomMap.set(nombre.toUpperCase(), (nomMap.get(nombre.toUpperCase()) || 0) + 1);
    if (ced) {
      cedMap.set(ced, (cedMap.get(ced) || 0) + 1);
      const v = validarCedula(ced, { tipo: 'nacional', requerido: false });
      if (!v.ok) digitosCed.push({ fila: i + 2, no, nombre, ced, err: v.error });
    }
    if (!r.direccion || !String(r.direccion).trim()) sinDir += 1;
    if (!r.telefono || !String(r.telefono).trim()) sinTel += 1;
    if (!r.latitud || !r.longitud) sinGps += 1;
    if (r.orden_visita === '' || r.orden_visita == null) sinOrden += 1;

    if (mon == null || sal == null || !plazo || !fd || !nombre) {
      faltantes.push({
        fila: i + 2,
        no,
        nombre,
        mon,
        sal,
        pag,
        plazo,
        fd,
        cobrador: r.cobrador_email,
      });
      continue;
    }

    const fin = calcularCuotaYDistribucion(mon, plazo, ['LUNES'], tasa);
    const total = fin.montoTotalPagar;
    sumaDes += mon;
    sumaSal += sal;
    sumaPag += pag || 0;
    sumaTot += total;
    if (sal <= 0.01) saldoCero += 1;
    if (sal > total + 1.5) {
      saldoGt.push({
        fila: i + 2,
        no,
        nombre,
        mon,
        total,
        sal,
        tasa: r.tasa_mensual,
        plazo,
      });
    }
    const pagEsp = Math.max(0, Number((total - sal).toFixed(2)));
    if (pag != null && Math.abs(pag - pagEsp) > 2) {
      descuadres.push({
        fila: i + 2,
        no,
        nombre,
        mon,
        total,
        sal,
        pag,
        pagEsp,
        diff: Number((pag - pagEsp).toFixed(2)),
        tasa: r.tasa_mensual,
        plazo,
        fd,
        fa,
      });
    }
    const cob = String(r.cobrador_email || '');
    if (cob.includes('1')) byCob[1].push(sal);
    else if (cob.includes('2')) byCob[2].push(sal);
  }

  const maxNo = Math.max(...nos, 0);
  const setNo = new Set(nos);
  const missingNos = [];
  for (let n = 1; n <= maxNo; n += 1) {
    if (!setNo.has(n)) missingNos.push(n);
  }
  const dupsCed = [...cedMap.entries()].filter(([, c]) => c > 1);
  const dupsNom = [...nomMap.entries()].filter(([, c]) => c > 1);

  const out = {
    archivo: path.basename(file),
    filas: rows.length,
    maxNo,
    n_missingNos: missingNos.length,
    missingNos: missingNos.slice(0, 40),
    n_dupsCed: dupsCed.length,
    dupsCed: dupsCed.slice(0, 15),
    n_dupsNombre: dupsNom.length,
    dupsNombre: dupsNom.slice(0, 10),
    n_cedFormato: digitosCed.length,
    muestraCed: digitosCed.slice(0, 5),
    n_faltantesCampos: faltantes.length,
    n_saldoMayorTotal: saldoGt.length,
    muestraSaldoMayor: saldoGt.slice(0, 8),
    n_descuadrePagado: descuadres.length,
    muestraDescuadre: descuadres
      .slice()
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
      .slice(0, 12),
    descuadreAbsTotal: Number(
      descuadres.reduce((s, d) => s + Math.abs(d.diff), 0).toFixed(2)
    ),
    totales: {
      desembolso: Number(sumaDes.toFixed(2)),
      totalAPagarCalc: Number(sumaTot.toFixed(2)),
      saldo: Number(sumaSal.toFixed(2)),
      pagadoEnExcel: Number(sumaPag.toFixed(2)),
      pagadoEsperado_totalMenosSaldo: Number((sumaTot - sumaSal).toFixed(2)),
      gapPagado: Number((sumaPag - (sumaTot - sumaSal)).toFixed(2)),
    },
    porCobrador: {
      c1: {
        n: byCob[1].length,
        saldo: Number(byCob[1].reduce((a, b) => a + b, 0).toFixed(2)),
      },
      c2: {
        n: byCob[2].length,
        saldo: Number(byCob[2].reduce((a, b) => a + b, 0).toFixed(2)),
      },
    },
    saldoCero,
    sinGps,
    sinOrden,
    sinDir,
    sinTel,
  };

  const outPath = path.join(ROOT, 'Evaluacion_Saldos_Cartera_31072026.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  console.log('\nJSON:', outPath);
}

main();
