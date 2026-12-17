/**
 * Normaliza cartera demo: nombres variados + cuotas/saldos coherentes (sin residuos C$0.04).
 * Uso: node src/scripts/normalizar-demo-cartera.js
 *      node src/scripts/normalizar-demo-cartera.js --dry-run
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');
const { calcularCuotaYDistribucion, generarAgendaDeCobro } = require('../utils/finanzasNube');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { hoyISO } = require('../utils/zonaHoraria');

const dryRun = process.argv.includes('--dry-run');

const PRIMEROS = [
  'Maria', 'Jose', 'Ana', 'Carlos', 'Lucia', 'Pedro', 'Rosa', 'Oscar', 'Carmen', 'Luis',
  'Patricia', 'Miguel', 'Sandra', 'Francisco', 'Glenda', 'Walter', 'Yolanda', 'Marvin', 'Xiomara', 'Boris',
  'Norma', 'Ricardo', 'Silvia', 'Ernesto', 'Adela', 'Hector', 'Olga', 'Sergio', 'Irma', 'Alfredo',
  'Edgar', 'Paula', 'Gilberto', 'Moises', 'Teresa', 'Abel', 'Danilo', 'Elmer', 'Noel', 'Karla',
  'Domingo', 'Flor', 'Cesar', 'Darwin', 'Efrain', 'Israel', 'Maximo', 'Wilmer', 'Samuel', 'Ulises',
  'Reynaldo', 'Susana', 'Benjamin', 'Jackeline', 'Mercedes', 'Ligia', 'Vanessa', 'Evelyn', 'Gloria', 'Ingrid',
  'Julissa', 'Maribel', 'Nancy', 'Fabio', 'Rocio', 'Gonzalo', 'Estela', 'Ignacio', 'Veronica', 'Ramiro',
  'Leticia', 'Emilio', 'Diana', 'Fidel', 'Angela', 'Julio', 'Beatriz', 'Marcos', 'Claudia', 'Nestor',
  'Alvaro', 'Sonia', 'Rodrigo', 'Miriam', 'Salvador', 'Gladys', 'Timoteo', 'Esperanza', 'Bernardo', 'Aurora',
  'Juana', 'Roberto', 'Sofia', 'Fernando', 'Gabriela', 'Rafael', 'Daniela', 'Andres', 'Valeria', 'Hugo',
];

const SEGUNDOS = [
  'Elena', 'Alberto', 'Beatriz', 'Daniel', 'Marina', 'Antonio', 'Isabel', 'Javier', 'Marisol', 'Josefina',
  'Alejandra', 'Angel', 'Cristina', 'Eduardo', 'Reyna', 'Raul', 'Victor', 'Griselda', 'Yadira', 'Marlen',
  'Susana', 'Araceli', 'Mercedes', 'Ligia', 'Vanessa', 'Evelyn', 'Gloria', 'Ingrid', 'Julissa', 'Maribel',
  'Nancy', 'Rocio', 'Estela', 'Veronica', 'Diana', 'Angela', 'Claudia', 'Miriam', 'Gladys', 'Esperanza',
  'Aurora', 'Jackeline', 'Leticia', 'Sonia', 'Lucia', 'Carlos', 'Rosa', 'Pedro', 'Teresa', 'Noel',
];

const APELLIDOS1 = [
  'Lopez', 'Garcia', 'Martinez', 'Rivas', 'Mejia', 'Torres', 'Zelaya', 'Baltodano', 'Corea', 'Jarquin',
  'Urbina', 'Tellez', 'Blandon', 'Guido', 'Duarte', 'Gutierrez', 'Centeno', 'Montenegro', 'Flores', 'Herrera',
  'Castillo', 'Navarro', 'Chavez', 'Morales', 'Ortega', 'Pineda', 'Ramos', 'Cruz', 'Reyes', 'Silva',
  'Aguilar', 'Delgado', 'Vargas', 'Jimenez', 'Mendoza', 'Suarez', 'Espinoza', 'Perez', 'Rodriguez', 'Gonzalez',
  'Ramirez', 'Sanchez', 'Diaz', 'Romero', 'Alvarez', 'Medina', 'Cordero', 'Palacios', 'Benavides', 'Zamora',
];

const APELLIDOS2 = [
  'Ruiz', 'Herrera', 'Castillo', 'Navarro', 'Chavez', 'Morales', 'Ortega', 'Pineda', 'Ramos', 'Cruz',
  'Reyes', 'Silva', 'Aguilar', 'Delgado', 'Vargas', 'Jimenez', 'Mendoza', 'Suarez', 'Espinoza', 'Perez',
  'Rodriguez', 'Gonzalez', 'Ramirez', 'Sanchez', 'Diaz', 'Romero', 'Alvarez', 'Medina', 'Cordero', 'Palacios',
  'Benavides', 'Zamora', 'Urbina', 'Guido', 'Duarte', 'Centeno', 'Montenegro', 'Flores', 'Blandon', 'Tellez',
  'Jarquin', 'Corea', 'Baltodano', 'Zelaya', 'Torres', 'Mejia', 'Rivas', 'Martinez', 'Garcia', 'Lopez',
];

function parseDias(raw) {
  if (!raw) return ['LUNES', 'MIERCOLES', 'VIERNES'];
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(arr) && arr.length ? arr.map((d) => String(d).toUpperCase()) : ['LUNES', 'MIERCOLES', 'VIERNES'];
  } catch {
    return ['LUNES', 'MIERCOLES', 'VIERNES'];
  }
}

function nombreParaIndice(i, usados) {
  const pLen = PRIMEROS.length;
  const sLen = SEGUNDOS.length;
  const a1Len = APELLIDOS1.length;
  const a2Len = APELLIDOS2.length;

  const block = Math.floor(i / pLen);
  const nom = {
    primer_nombre: PRIMEROS[i % pLen],
    segundo_nombre: SEGUNDOS[(i * 3 + block) % sLen],
    primer_apellido: APELLIDOS1[(i * 5 + block) % a1Len],
    segundo_apellido: APELLIDOS2[(i * 7 + block) % a2Len],
  };
  nom.nombre_completo = [nom.primer_nombre, nom.segundo_nombre, nom.primer_apellido, nom.segundo_apellido]
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const key = nom.nombre_completo.toLowerCase();
  if (usados.has(key)) {
    nom.segundo_apellido = `${nom.segundo_apellido} ${String(i + 1).padStart(2, '0')}`;
    nom.nombre_completo = [nom.primer_nombre, nom.segundo_nombre, nom.primer_apellido, nom.segundo_apellido]
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  usados.add(nom.nombre_completo.toLowerCase());
  return nom;
}

function pctPagadoIndice(i) {
  return 0.28 + (i % 31) * 0.018;
}

async function rebuildPrestamo(conn, prestamo, idx) {
  const dias = parseDias(prestamo.dias_de_cobro);
  const monto = Number(prestamo.monto_desembolsado) || 5000;
  const plazo = Math.max(8, Number(prestamo.plazo_semanas) || 16);
  const tasaMensual = Number(prestamo.tasa_interes_aplicada) > 1
    ? Number(prestamo.tasa_interes_aplicada) / 100
    : Number(prestamo.tasa_interes_aplicada) || 0.10;

  const rawFecha = prestamo.fecha_desembolso;
  const fechaInicio = rawFecha instanceof Date
    ? rawFecha.toISOString().slice(0, 10)
    : String(rawFecha || hoyISO()).match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || hoyISO();

  const fin = calcularCuotaYDistribucion(monto, plazo, dias, tasaMensual);
  const agenda = generarAgendaDeCobro(fechaInicio, plazo, dias, fin.cuotaPorDiaDeCobro);
  if (!agenda.length) {
    console.warn(`  ⚠ Sin agenda: ${prestamo.id} fecha=${rawFecha}`);
    return null;
  }

  const sumAgenda = Number(agenda.reduce((s, c) => s + Number(c.monto_programado || 0), 0).toFixed(2));
  const diffAgenda = Number((fin.montoTotalPagar - sumAgenda).toFixed(2));
  if (Math.abs(diffAgenda) > 0.001) {
    const ult = agenda[agenda.length - 1];
    ult.monto_programado = Number((Number(ult.monto_programado) + diffAgenda).toFixed(2));
  }

  const pct = pctPagadoIndice(idx);
  const cuotasCompletas = Math.min(
    agenda.length - 1,
    Math.floor((fin.montoTotalPagar * pct) / fin.cuotaPorDiaDeCobro)
  );
  const pagadoHist = Number((cuotasCompletas * fin.cuotaPorDiaDeCobro).toFixed(2));
  let saldoFinal = Number((fin.montoTotalPagar - pagadoHist).toFixed(2));

  if (dryRun) {
    return { saldo: saldoFinal, cuotaDia: fin.cuotaPorDiaDeCobro, cuotasCompletas, total: agenda.length };
  }

  await conn.execute('DELETE FROM Cuotas_Calendario WHERE prestamo_id = ?', [prestamo.id]);
  await conn.execute(
    `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamo.id]
  );

  for (let j = 0; j < agenda.length; j += 1) {
    const c = agenda[j];
    await conn.execute(
      `INSERT INTO Cuotas_Calendario (id, prestamo_id, fecha_programada, monto_programado, monto_pagado, estado, is_synced)
       VALUES (?, ?, ?, ?, 0, 'Programada', 1)`,
      [uuidv4(), prestamo.id, c.fecha_programada, c.monto_programado]
    );
  }

  if (pagadoHist > 0.01) {
    const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
    await aplicarMontoACuotas(conn, prestamo.id, pagadoHist, fechaInicio);
    const [[cal]] = await conn.execute(
      `SELECT COALESCE(SUM(monto_pagado), 0) AS pagado FROM Cuotas_Calendario
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [prestamo.id]
    );
    const sumCuotas = Number(Number(cal.pagado || 0).toFixed(2));
    const cobradorId = prestamo.cobrador_id || prestamo.cliente_cobrador_id;
    await conn.execute(
      `INSERT INTO Pagos (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud, is_synced, registrado_por_admin)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1)`,
      [uuidv4(), prestamo.id, cobradorId, sumCuotas, `${fechaInicio}T12:00:00.000Z`]
    );
    saldoFinal = Number((fin.montoTotalPagar - sumCuotas).toFixed(2));
  }

  await conn.execute(
    `UPDATE Prestamos SET
       plazo_semanas = ?, tasa_interes_aplicada = ?, cuota_semanal_base = ?,
       monto_total_pagar = ?, saldo_pendiente = ?, frecuencia_semana = ?,
       dias_de_cobro = ?, estado = 'Activo', updated_at = NOW(), is_synced = 1
     WHERE id = ?`,
    [
      plazo,
      fin.tasaInteresAplicada,
      fin.cuotaSemanalBase,
      fin.montoTotalPagar,
      saldoFinal,
      fin.frecuenciaSemanal,
      JSON.stringify(dias),
      prestamo.id,
    ]
  );

  return { saldo: saldoFinal, cuotaDia: fin.cuotaPorDiaDeCobro };
}

async function main() {
  const clientes = await query(
    `SELECT id, nombre_completo FROM Clientes WHERE deleted_at IS NULL ORDER BY id`
  );
  const prestamos = await query(
    `SELECT p.*, c.cobrador_id AS cliente_cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.estado = 'Activo' AND p.deleted_at IS NULL
     ORDER BY c.id`
  );

  console.log(`${dryRun ? 'DRY-RUN' : 'APLICAR'} — ${clientes.length} clientes, ${prestamos.length} préstamos\n`);

  const usados = new Set();
  for (let i = 0; i < clientes.length; i += 1) {
    const c = clientes[i];
    const nom = nombreParaIndice(i, usados);
    if (dryRun && i < 8) console.log(`  ${c.id} → ${nom.nombre_completo}`);
    if (!dryRun) {
      await query(
        `UPDATE Clientes SET primer_nombre=?, segundo_nombre=?, primer_apellido=?, segundo_apellido=?,
           nombre_completo=?, is_synced=1, updated_at=NOW() WHERE id=?`,
        [nom.primer_nombre, nom.segundo_nombre, nom.primer_apellido, nom.segundo_apellido, nom.nombre_completo, c.id]
      );
    }
  }

  let okPrest = 0;
  for (let i = 0; i < prestamos.length; i += 1) {
    if (dryRun) {
      okPrest += 1;
      continue;
    }
    const conn = await getConnection();
    try {
      await conn.beginTransaction();
      const r = await rebuildPrestamo(conn, prestamos[i], i);
      await conn.commit();
      if (r) okPrest += 1;
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    if ((i + 1) % 10 === 0 || i === prestamos.length - 1) {
      process.stdout.write(`  préstamos ${i + 1}/${prestamos.length}\r`);
    }
  }

  const version = new Date().toISOString();
  if (!dryRun) {
    const exVer = await query(`SELECT id FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION' LIMIT 1`);
    if (exVer.length) {
      await query(
        `UPDATE Parametros_Globales SET valor = ?, updated_at = NOW() WHERE clave = 'CARTERA_DEMO_VERSION'`,
        [version]
      );
    } else {
      await query(
        `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
         VALUES (?, 'CARTERA_DEMO_VERSION', ?, 'Versión cartera demo para sync app', 1)`,
        [uuidv4(), version]
      );
    }
  }

  console.log(`\n✅ Nombres: ${clientes.length} | Préstamos reconstruidos: ${okPrest}`);
  if (!dryRun) console.log(`   CARTERA_DEMO_VERSION = ${version}`);

  if (!dryRun) {
    const top = await query(`
      SELECT SUBSTRING_INDEX(nombre_completo,' ',1) AS p, COUNT(*) n FROM Clientes
      WHERE deleted_at IS NULL GROUP BY p ORDER BY n DESC LIMIT 8`);
    console.log('\nDistribución primer nombre:');
    top.forEach((r) => console.log(`  ${r.p} → ${r.n}`));

    const [bajas] = await query(`
      SELECT COUNT(*) n FROM Cuotas_Calendario cc
      JOIN Prestamos p ON p.id=cc.prestamo_id AND p.estado='Activo'
      WHERE cc.estado IN ('Programada','Parcial') AND cc.deleted_at IS NULL
        AND (cc.monto_programado - cc.monto_pagado) < 5`);
    console.log('Cuotas pendientes < C$5:', bajas.n);

    const cob = await query(`SELECT id FROM Usuarios WHERE email='cobrador2' LIMIT 1`);
    if (cob[0]) {
      const ag = await buildAgendaCobrador(query, cob[0].id);
      const b = ag.agenda.filter((a) => Number(a.monto_programado || 0) < 5);
      console.log(`Agenda cobrador2 monto < C$5: ${b.length}/${ag.agenda.length}`);
      console.log('Muestra:');
      ag.agenda.slice(0, 5).forEach((a) =>
        console.log(`  ${a.nombre_completo} | C$ ${Number(a.monto_programado).toFixed(2)}`)
      );
    }
  }
}

main()
  .catch((e) => {
    console.error('❌', e.message);
    process.exit(1);
  })
  .finally(() => pool.end());
