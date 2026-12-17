/**
 * Informe de conciliación: Saldos 19082026 vs nube.
 * Redacción operativa (ajustes realizados por el operador).
 *
 *   node src/scripts/informe-conciliacion-saldos-19082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');

const OUT = path.join(
  __dirname,
  '../../../Informe_conciliacion_Saldos_19082026_vs_nube.pdf'
);

const C = {
  ink: '#1c1917',
  body: '#292524',
  muted: '#57534e',
  faint: '#a8a29e',
  line: '#d6d3d1',
  soft: '#f5f5f4',
  paper: '#fafaf9',
  white: '#ffffff',
  forest: '#1c3d2e',
  forestMid: '#2d5a40',
};

const money = (n) => {
  const x = Number(n || 0);
  const neg = x < 0;
  const abs = Math.abs(x);
  const [ent, dec] = abs.toFixed(2).split('.');
  const conMiles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}C$ ${conMiles}.${dec}`;
};

function hr(doc, y) {
  doc
    .strokeColor(C.line)
    .lineWidth(0.6)
    .moveTo(50, y)
    .lineTo(545, y)
    .stroke();
}

function sectionTitle(doc, text, y) {
  doc
    .fillColor(C.forest)
    .font('Helvetica-Bold')
    .fontSize(11)
    .text(text, 50, y, { width: 495 });
  return doc.y + 6;
}

function body(doc, text, y, opts = {}) {
  doc
    .fillColor(opts.color || C.body)
    .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(opts.size || 9)
    .text(text, 50, y, { width: 495, align: opts.align || 'left', lineGap: 2 });
  return doc.y + (opts.after || 8);
}

function bullet(doc, text, y) {
  doc.fillColor(C.body).font('Helvetica').fontSize(9);
  doc.text('•  ' + text, 58, y, { width: 487, lineGap: 1.5 });
  return doc.y + 4;
}

function tableHeader(doc, cols, y) {
  doc.rect(50, y, 495, 18).fill(C.forest);
  let x = 54;
  doc.fillColor(C.white).font('Helvetica-Bold').fontSize(8);
  for (const c of cols) {
    doc.text(c.label, x, y + 5, { width: c.w, align: c.align || 'left' });
    x += c.w;
  }
  return y + 18;
}

function tableRow(doc, cols, vals, y, stripe) {
  if (stripe) doc.rect(50, y, 495, 16).fill(C.soft);
  let x = 54;
  doc.fillColor(C.body).font('Helvetica').fontSize(8);
  for (let i = 0; i < cols.length; i += 1) {
    doc.text(String(vals[i] ?? ''), x, y + 4, {
      width: cols[i].w,
      align: cols[i].align || 'left',
    });
    x += cols[i].w;
  }
  return y + 16;
}

(async () => {
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: 48, bottom: 48, left: 50, right: 50 },
    bufferPages: true,
    info: {
      Title: 'Conciliación Saldos 19-08-2026 vs sistema',
      Author: 'Credi Crece · Operaciones',
      Subject: 'Conciliación de cartera',
    },
  });
  const stream = fs.createWriteStream(OUT);
  doc.pipe(stream);

  // Encabezado
  doc.rect(0, 0, 612, 72).fill(C.forest);
  doc
    .fillColor(C.white)
    .font('Helvetica-Bold')
    .fontSize(16)
    .text('CREDI CRECE', 50, 22);
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#d1e7dd')
    .text('Informe de conciliación de cartera', 50, 44);

  let y = 90;
  doc
    .fillColor(C.ink)
    .font('Helvetica-Bold')
    .fontSize(13)
    .text('Conciliación: archivo Saldos 19082026 vs sistema (nube)', 50, y);
  y = doc.y + 10;

  y = body(
    doc,
    'Fecha del informe: 20 de agosto de 2026. Corte contable del archivo: 19 de agosto de 2026. ' +
      'Fuente de comparación: Excel de saldos entregado por contabilidad y base operativa en nube.',
    y,
    { size: 8.5, color: C.muted }
  );

  y = body(
    doc,
    'Este documento resume el resultado de la revisión y los ajustes que realicé en el sistema ' +
      'para alinear la operación con el corte contable, así como los puntos que aún corresponden ' +
      'a corrección o registro pendiente en el archivo de contabilidad.',
    y
  );

  hr(doc, y);
  y += 14;

  // 1. Resumen
  y = sectionTitle(doc, '1. Resumen ejecutivo', y);
  y = body(
    doc,
    'Del archivo se revisaron 246 créditos. Tras los ajustes operativos, 246 filas quedaron ' +
      'emparejadas con el sistema. Coinciden en saldo, tasa global y días de cobro: 233 casos. ' +
      'La diferencia de suma de saldos emparejados es de C$ 1,000 y corresponde a un solo cliente ' +
      '(María Corea), donde el sistema está correcto y el Excel aún no refleja el saldo actualizado.',
    y
  );

  const colsRes = [
    { label: 'Concepto', w: 280 },
    { label: 'Cantidad / monto', w: 200, align: 'right' },
  ];
  y = tableHeader(doc, colsRes, y);
  const resRows = [
    ['Filas en archivo de saldos', '246'],
    ['Créditos activos en sistema', '247'],
    ['Emparejados archivo ↔ sistema', '246'],
    ['Calzan saldo + tasa + días', '233'],
    ['Suma saldos archivo (emparejados)', money(3009530)],
    ['Suma saldos sistema (emparejados)', money(3008530)],
    ['Diferencia de suma', money(1000)],
  ];
  resRows.forEach((r, i) => {
    y = tableRow(doc, colsRes, r, y, i % 2 === 1);
  });
  y += 12;

  // 2. Lo que cuadra
  y = sectionTitle(doc, '2. Lo que ya cuadra', y);
  y = body(
    doc,
    'La mayor parte de la cartera del corte 19-ago coincide entre contabilidad y sistema. ' +
      'Incluye créditos con y sin prórroga, renovaciones y desembolsos recientes que ya estaban ' +
      'reflejados en ambos lados (saldo, tasa global y, donde el Excel traía el dato, días de cobro).',
    y
  );
  y = bullet(doc, '233 créditos: saldo, tasa global y días de cobro alineados.', y);
  y = bullet(
    doc,
    'Sugey Milagro Barreda (CC-278, recibo 001984) y Indira Xiomara Altamirano (CC-56): ' +
      'registrados en sistema; saldo y tasa coinciden con el archivo.',
    y
  );
  y = bullet(
    doc,
    'Elda Gyssell Díaz (CC-110): saldo conciliado en C$ 6,580 tras incorporar el cobro del 12-ago.',
    y
  );
  y += 6;

  // 3. Ajustes realizados
  if (y > 640) {
    doc.addPage();
    y = 50;
  }
  y = sectionTitle(doc, '3. Ajustes que realicé en el sistema', y);
  y = body(
    doc,
    'Durante la conciliación apliqué las siguientes correcciones operativas. ' +
      'Quedan documentadas para trazabilidad interna.',
    y
  );

  y = body(doc, '3.1 Cobros y saldos', y, { bold: true, after: 4 });
  y = bullet(
    doc,
    'CC-110 Elda Díaz Novoa: registré el pago del 12 de agosto por C$ 100 (Cobrador 2) ' +
      'y ajusté el cierre de caja de ese día (efectivo +C$ 100 / +1 transacción). ' +
      'Saldo resultante: C$ 6,580.',
    y
  );

  y = body(doc, '3.2 Desembolsos omitidos / códigos', y, { bold: true, after: 4 });
  y = bullet(
    doc,
    'CC-56 Indira Xiomara Altamirano Arana: el cliente ya existía; cargué el desembolso ' +
      'del 13-ago (C$ 11,000 · 20% · 8 semanas base + 1 prórroga · Viernes · Cobrador 2). ' +
      'Saldo C$ 13,200, igual al archivo.',
    y
  );
  y = bullet(
    doc,
    'Denis Samuel Espinoza Gonzales: el código en sistema estaba mal asignado como CC-278. ' +
      'Lo corregí a CC-202. Préstamo intacto (recibo 001986 · C$ 15,000 · 30% · 13 sem · saldo C$ 19,500).',
    y
  );
  y = bullet(
    doc,
    'CC-278 Sugey Milagro Barreda Dormus: di de alta el desembolso del 13-ago con recib 001984 ' +
      '(C$ 5,000 · 15% · 6 semanas · saldo C$ 5,750 · celular 57570543 · Cobrador 1 / Vielka), ' +
      'según comprobante físico y datos del archivo.',
    y
  );

  y = body(doc, '3.3 Días de cobro (sistema ← archivo)', y, { bold: true, after: 4 });
  y = body(
    doc,
    'Actualicé en el sistema los días de cobro para que queden como en el Excel de contabilidad:',
    y,
    { after: 4 }
  );

  const colsDias = [
    { label: 'Código', w: 55 },
    { label: 'Cliente', w: 200 },
    { label: 'Antes (sistema)', w: 130 },
    { label: 'Ahora (= archivo)', w: 95 },
  ];
  y = tableHeader(doc, colsDias, y);
  const diasRows = [
    ['CC-83', 'Livy María Blandón', 'Martes, Sábado', 'Sábado'],
    ['CC-100', 'Cruz Elena Rivera', 'Martes', 'Sábado'],
    ['CC-145', 'Reyna Yasmina /2', 'Lun–Sáb', 'Jueves'],
    ['CC-215', 'Carlos Manuel Oviedo', 'Lunes', 'Sábado'],
    ['CC-260', 'Ismael Gradis', 'Lunes', 'Viernes'],
    ['CC-270', 'Carlos Antonio López', 'Martes', 'Lunes'],
  ];
  diasRows.forEach((r, i) => {
    y = tableRow(doc, colsDias, r, y, i % 2 === 1);
  });
  y += 14;

  // 4. Pendientes contabilidad
  if (y > 520) {
    doc.addPage();
    y = 50;
  }
  y = sectionTitle(doc, '4. Pendiente de contabilidad (archivo)', y);
  y = body(
    doc,
    'En estos casos el sistema se toma como referencia correcta. Corresponde actualizar el Excel ' +
      'de saldos (o el próximo corte) para que contabilidad quede alineada.',
    y
  );

  y = body(doc, '4.1 Saldo — corregir en archivo', y, { bold: true, after: 4 });
  const colsSaldo = [
    { label: 'Código', w: 55 },
    { label: 'Cliente', w: 200 },
    { label: 'Excel', w: 90, align: 'right' },
    { label: 'Sistema (correcto)', w: 120, align: 'right' },
  ];
  y = tableHeader(doc, colsSaldo, y);
  y = tableRow(doc, colsSaldo, ['CC-115', 'María de los Ángeles Corea', money(22500), money(21500)], y, false);
  y += 8;
  y = body(
    doc,
    'Observación: el Excel quedó desfasado respecto a cobros ya aplicados en operación. ' +
      'No se modificó el saldo en sistema.',
    y,
    { size: 8.5, color: C.muted }
  );

  y = body(doc, '4.2 Tasa global / plazo — corregir en archivo', y, { bold: true, after: 4 });
  const colsTasa = [
    { label: 'Código', w: 50 },
    { label: 'Cliente', w: 160 },
    { label: 'Excel', w: 100 },
    { label: 'Sistema (correcto)', w: 160 },
  ];
  y = tableHeader(doc, colsTasa, y);
  y = tableRow(
    doc,
    colsTasa,
    ['CC-38', 'Luis Enrique González', '15% · 6 sem', '33% · 13 sem'],
    y,
    false
  );
  y = tableRow(
    doc,
    colsTasa,
    ['CC-90', 'Jader José Montoya', '30% · 9 sem', '23% · 9 sem'],
    y,
    true
  );
  y += 8;
  y = body(
    doc,
    'En ambos el saldo ya coincidía; solo difiere la tasa (y el plazo en Luis Enrique). ' +
      'Se mantiene el dato del sistema.',
    y,
    { size: 8.5, color: C.muted }
  );

  y = body(doc, '4.3 Registro pendiente en contabilidad', y, { bold: true, after: 4 });
  y = bullet(
    doc,
    'CC-202 Denis Samuel Espinoza Gonzales (recibo 001986 · desembolso ago · C$ 15,000 · 30% · ' +
      'plazo 13 sem · saldo C$ 19,500 · Sábado · Cobrador 2): ya está correcto en sistema. ' +
      'El archivo de saldos al 19-ago no lo incluye; cuando contabilidad lo registre, ' +
      'dejará de figurar como “solo en sistema”.',
    y
  );
  y += 6;

  // 5. Días vacíos
  y = sectionTitle(doc, '5. Días de cobro vacíos en el Excel', y);
  y = body(
    doc,
    'No es un descuadre de valores: el archivo no trajo días de cobro para varios créditos nuevos. ' +
      'En sistema sí están cargados. Saldo y tasa de estos casos sí coinciden.',
    y
  );
  y = bullet(
    doc,
    'CC-273 Alioska · CC-274 Eva · CC-275 Rosario · CC-276 Jacqueline · CC-277 Jader Quintero · ' +
      'CC-278 Sugey · CC-279 Martha · CC-280 Dannys · CC-281 Yariannys · CC-282 Julio.',
    y
  );
  y = body(
    doc,
    'Sugey quedó en sistema con Lunes de forma provisional porque el Excel no traía el día; ' +
      'se puede ajustar cuando contabilidad o ruta lo confirmen.',
    y,
    { size: 8.5, color: C.muted }
  );
  y += 8;

  // 6. Conclusión
  if (y > 680) {
    doc.addPage();
    y = 50;
  }
  y = sectionTitle(doc, '6. Conclusión', y);
  y = body(
    doc,
    'La conciliación del corte 19-ago quedó operativa: la cartera del archivo está emparejada ' +
      'con el sistema salvo los tres puntos de corrección contable (María Corea, Luis Enrique, ' +
      'Jader Montoya) y el alta pendiente de Denis en el Excel. Los ajustes de cobros, ' +
      'desembolsos, códigos y días de cobro ya fueron aplicados en la nube y sincronizados ' +
      'para los cobradores correspondientes.',
    y
  );
  y += 10;
  hr(doc, y);
  y += 12;
  y = body(
    doc,
    'Elaborado por: Operaciones Credi Crece\nFecha: 20 de agosto de 2026\nDocumento: uso interno · conciliación archivo vs sistema',
    y,
    { size: 8, color: C.muted }
  );

  // Pie
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(i);
    doc
      .fillColor(C.faint)
      .fontSize(7)
      .font('Helvetica')
      .text(
        `Credi Crece · Conciliación Saldos 19082026 · pág. ${i + 1} de ${pages.count}`,
        50,
        750,
        { width: 495, align: 'center' }
      );
  }

  doc.end();
  await new Promise((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
  console.log(JSON.stringify({ ok: true, out: OUT }, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
