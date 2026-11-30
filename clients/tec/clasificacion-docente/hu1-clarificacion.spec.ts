import { test, expect } from '../../../lib/fixtures';
import { abrirPostulacion, boton, dialogo, estado } from './lib/postulacion';

// HU 1 – «Ver respuesta a Clarificación» siempre activo para consulta por rol.
// Datos de QA (2026-11-09): postulaciones y relaciones leídas de la BD, no se modifican.
//   9951  conv. cerrada, resultados publicados, clarificación respondida, comité evaluó (3)
//         postulante L00556704, representante L00579532, coordinador/secretario L00000021
//   9954  conv. cerrada, resultados publicados, respondida; miembro de subcomité L03089625,
//         presidente (coordinador) L00369652, secretario L00571505, admin secundario L00163550
//   9596  conv. cerrada, resultados publicados, solicitada; miembro de subcomité L00369652
// El miembro de subcomité trabaja en la app con el rol evaluador1..3: el selector «Cambiar rol»
// nunca ofrece `miembrosubcomite` (setRolesDisponibles no lo incluye).
// Relaciones por usuario: tools/qa-roles.js.
//   10008 conv. en curso, sin publicar, solicitada con plazo vencido (2026-10-05), comité evaluó (1)
//         postulante L00556704, representante L00571505
//   10014 conv. en curso, resultados publicados, solicitada en plazo (2027-11-12); postulante L00003899
//   10002 conv. en curso, respondida, comité sin evaluar; representante L00369652
//   9934  sin clarificación; postulante L00556704

type Caso = {
  titulo: string; tags: string; nomina: string; id: number; role?: string; admin?: boolean;
  esperado: 'ver' | 'oculto'; soloLectura?: boolean;
};

const casos: Caso[] = [
  { titulo: 'CA1 postulante ve la respuesta con convocatoria cerrada', tags: '@postulante', nomina: 'L00556704', id: 9951, role: 'postulante', esperado: 'ver', soloLectura: true },
  { titulo: 'CA1 admin ve la respuesta con convocatoria cerrada', tags: '@admin', nomina: 'L01472357', id: 9951, admin: true, esperado: 'ver' },
  { titulo: 'CA1 coordinador/secretario ve la respuesta con convocatoria cerrada', tags: '@subcomite', nomina: 'L00000021', id: 9951, role: 'subcomite', esperado: 'ver' },
  { titulo: 'CA1 miembro de subcomité (evaluador) ve la respuesta con convocatoria cerrada', tags: '@miembrosubcomite', nomina: 'L00369652', id: 9596, role: 'evaluador1', esperado: 'ver' },
  { titulo: 'CA1 miembro de subcomité (evaluador) ve la respuesta con convocatoria cerrada', tags: '@miembrosubcomite', nomina: 'L03089625', id: 9954, role: 'evaluador1', esperado: 'ver' },
  { titulo: 'CA1 admin secundario ve la respuesta con convocatoria cerrada', tags: '@adminsecundario', nomina: 'L00163550', id: 9954, admin: true, esperado: 'ver' },
  { titulo: 'CA1 presidente de comité ve la respuesta con convocatoria cerrada', tags: '@subcomite @presidente', nomina: 'L00369652', id: 9954, role: 'subcomite', esperado: 'ver' },
  { titulo: 'CA1 secretario de comité ve la respuesta con convocatoria cerrada', tags: '@subcomite @secretario', nomina: 'L00571505', id: 9954, role: 'subcomite', esperado: 'ver' },
  { titulo: 'CA2 sin clarificación no hay botón', tags: '@postulante', nomina: 'L00556704', id: 9934, role: 'postulante', esperado: 'oculto' },
  { titulo: 'RN4 postulante con plazo vencido: solo lectura', tags: '@postulante', nomina: 'L00556704', id: 10008, role: 'postulante', esperado: 'ver', soloLectura: true },
  { titulo: 'RN4 postulante con resultados publicados: solo lectura', tags: '@postulante', nomina: 'L00003899', id: 10014, role: 'postulante', esperado: 'ver', soloLectura: true },
  { titulo: 'RN5 representante ve la respuesta tras evaluación del comité (resultados publicados)', tags: '@representante', nomina: 'L00579532', id: 9951, role: 'representante', esperado: 'ver', soloLectura: true },
  { titulo: 'RN5 representante ve la respuesta tras evaluación del comité (sin publicar)', tags: '@representante', nomina: 'L00571505', id: 10008, role: 'representante', esperado: 'ver', soloLectura: true },
  { titulo: 'RN5 representante no ve la respuesta antes de la evaluación del comité', tags: '@representante', nomina: 'L00369652', id: 10002, role: 'representante', esperado: 'oculto' },
];

for (const c of casos) {
  test(`${c.titulo} (#${c.id}) @hu1 @postulaciones ${c.tags}`, async ({ asUser, openApp }) => {
    const page = await asUser(c.nomina);
    const frame = await abrirPostulacion(page, openApp, c.id, { role: c.role, admin: c.admin });
    const e = await estado(frame);
    const info = JSON.stringify(e);
    console.log(`#${c.id} ${c.nomina} ${info}`);
    // El caso solo vale si la app quedó con el rol que se quiere probar.
    if (c.role) expect(e.rol, info).toBe(c.role);

    if (c.esperado === 'oculto') {
      await expect(boton.ver(frame), info).toHaveCount(0);
      await expect(boton.responder(frame), info).toHaveCount(0);
      return;
    }

    await expect(boton.ver(frame), info).toBeVisible();
    await expect(boton.ver(frame), info).toBeEnabled();
    await expect(boton.responder(frame), info).toHaveCount(0);

    await boton.ver(frame).click();
    const d = dialogo(frame);
    await expect(d, info).toBeVisible({ timeout: 20_000 });
    if (c.soloLectura) {
      await expect(d.getByRole('button', { name: 'Aceptar', exact: true }), info).toHaveCount(0);
      const editables = d.locator('textarea:not([readonly]):not([disabled])');
      await expect(editables, info).toHaveCount(0);
    }
  });
}

// ───────────── Casos agregados (@faltante): solo criterios y reglas de la HU ─────────────

/** Abre el diálogo de clarificación y devuelve lo que el modelo le entrega al rol. */
async function abrirDialogo(frame: any) {
  // El postulante en plazo tiene «Responder clarif.»; el resto, «Ver respuesta clarif.».
  await ((await boton.responder(frame).count()) ? boton.responder(frame) : boton.ver(frame)).click();
  const d = dialogo(frame);
  await expect(d).toBeVisible({ timeout: 20_000 });
  const articulos: any[] = await frame.evaluate(() =>
    ((window as any).sap.ui.getCore().getModel().getProperty('/respuestaClarificacion/articulos') || []).map((a: any) => ({
      solicitud: a.solicitud, comentarios: a.comentarios,
      archivos: (a.archivos?.lista || []).length, editable: !!a.archivos?.editable,
    })));
  return { d, articulos };
}

// CA3 – ejemplos de la HU: el postulante ve la solicitud y su respuesta; el administrador
// ve la respuesta (argumentos y documentos) y la votación de evaluadores (estatus y gráfica).
test('CA3 postulante ve la solicitud y su respuesta, sin la votación (#9951) @hu1 @postulaciones @postulante @faltante', async ({ asUser, openApp }) => {
  const page = await asUser('L00556704');
  const frame = await abrirPostulacion(page, openApp, 9951, { role: 'postulante' });
  const { d, articulos } = await abrirDialogo(frame);
  const info = JSON.stringify(articulos);

  expect(articulos.length, info).toBeGreaterThan(0);
  expect(articulos.some(a => !!a.solicitud), `solicitud: ${info}`).toBe(true);
  expect(articulos.some(a => !!a.comentarios || a.archivos > 0), `respuesta: ${info}`).toBe(true);
  await expect(d.getByText('Solicitud', { exact: true }).first()).toBeVisible();
  await expect(d.getByRole('tab', { name: /Resultados/ }), 'el postulante no ve la votación').toHaveCount(0);
});

// #9954: tiene votos registrados (resultadoGeneral con datos). #9951 no tiene, no hay gráfica que mostrar.
test('CA3 admin ve la respuesta y la votación con estatus y gráfica (#9954) @hu1 @postulaciones @admin @faltante', async ({ asUser, openApp }) => {
  const page = await asUser('L01472357');
  const frame = await abrirPostulacion(page, openApp, 9954, { admin: true });
  const { d, articulos } = await abrirDialogo(frame);
  const info = JSON.stringify(articulos);

  // Respuesta: argumentos y documentos.
  expect(articulos.some(a => !!a.comentarios), `argumentos: ${info}`).toBe(true);
  expect(articulos.some(a => a.archivos > 0), `documentos: ${info}`).toBe(true);

  // Votación de evaluadores: estatus por evaluador y gráfica.
  const tab = d.getByRole('tab', { name: /Resultados/ });
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(d.locator('table.sapMListTbl tbody tr.sapMLIB').first(), 'estatus de votación por evaluador').toBeVisible({ timeout: 20_000 });
  await expect(d.locator('.sapVizFrame').first(), 'gráfica de resultados').toBeVisible({ timeout: 20_000 });
});

// CA2 – sin clarificación solicitada el botón tampoco está para los administradores.
for (const [rol, nomina] of [['admin', 'L01472357'], ['adminsecundario', 'L00163550']] as const) {
  test(`CA2 sin clarificación no hay botón para ${rol} (#9934) @hu1 @postulaciones @${rol} @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser(nomina);
    const frame = await abrirPostulacion(page, openApp, 9934, { admin: true });
    const info = JSON.stringify(await estado(frame));
    await expect(boton.ver(frame), info).toHaveCount(0);
    await expect(boton.responder(frame), info).toHaveCount(0);
  });
}

// CA1 – activo en todo momento: también con la convocatoria en curso.
for (const id of [10008, 10014]) {
  test(`CA1 admin ve la respuesta con convocatoria en curso (#${id}) @hu1 @postulaciones @admin @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser('L01472357');
    const frame = await abrirPostulacion(page, openApp, id, { admin: true });
    const info = JSON.stringify(await estado(frame));
    await expect(boton.ver(frame), info).toBeVisible();
    await expect(boton.ver(frame), info).toBeEnabled();
    await boton.ver(frame).click();
    await expect(dialogo(frame), info).toBeVisible({ timeout: 20_000 });
  });
}

// RN4 – fuera de su ventana el postulante tampoco puede adjuntar ni quitar documentos.
for (const [nomina, id, motivo] of [['L00556704', 10008, 'plazo vencido'], ['L00003899', 10014, 'resultados publicados']] as const) {
  test(`RN4 postulante con ${motivo}: no puede adjuntar documentos (#${id}) @hu1 @postulaciones @postulante @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser(nomina);
    const frame = await abrirPostulacion(page, openApp, id, { role: 'postulante' });
    const { d, articulos } = await abrirDialogo(frame);
    const info = JSON.stringify(articulos);
    expect(articulos.length, info).toBeGreaterThan(0);
    expect(articulos.every(a => !a.editable), info).toBe(true);
    await expect(d.getByRole('button', { name: /Agregar evidencia/ }), info).toHaveCount(0);
    await expect(d.locator('.sapMLIBIconDel, .sapMListDel .sapMBtn'), 'sin botón de eliminar').toHaveCount(0);
  });
}

// RN4 – el CAP devuelve la fecha límite en UTC sin zona ("2026-11-18T16:15:00"). Si el front la
// toma como hora local, el plazo vence horas tarde (bug reportado el 18/11). Se fuerza un plazo
// a ±1 h interceptando postulaciones_get (no se tocan datos de QA); el navegador no está en UTC.
for (const [titulo, deltaMs, editable] of [['vencido hace 1 h', -3600_000, false], ['que vence en 1 h', 3600_000, true]] as const) {
  test(`RN4 postulante con plazo ${titulo} (UTC sin zona): ${editable ? 'puede' : 'no puede'} responder (#10008) @hu1 @postulaciones @postulante`, async ({ asUser, openApp }) => {
    const page = await asUser('L00556704');
    const limite = new Date(Date.now() + deltaMs).toISOString().slice(0, 19);
    await page.context().route(/postulaciones_get(\?|$)/, async route => {
      const resp = await route.fetch();
      const json = await resp.json();
      if (json?.entity) json.entity.FECHALIMITESOLICITUDCLARIFICACION = limite;
      await route.fulfill({ response: resp, json });
    });
    const frame = await abrirPostulacion(page, openApp, 10008, { role: 'postulante' });
    const e = await estado(frame);
    const info = JSON.stringify({ limite, ...e });
    expect(e.vencida, info).toBe(!editable);
    await expect(editable ? boton.responder(frame) : boton.ver(frame), info).toBeVisible();
    const { articulos } = await abrirDialogo(frame);
    expect(articulos.length, info).toBeGreaterThan(0);
    expect(articulos.every(a => a.editable === editable), JSON.stringify(articulos)).toBe(true);
  });
}
