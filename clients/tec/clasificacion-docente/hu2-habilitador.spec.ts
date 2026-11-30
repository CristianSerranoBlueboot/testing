import { test, expect } from '../../../lib/fixtures';
import { environment, load } from '../../../lib/config';
import { abrirPostulacion } from './lib/postulacion';

// HU 2 – Mejoras del habilitador. Solo lectura: ningún caso crea ni modifica datos en QA
// (CA03 bloquea por red cualquier llamada a postulaciones_create).
// Datos QA (2026-11-09): L00556704 (nómina < 3.500.000, BD '00556704') tiene #9951 y #10008
// (convocatoria en curso); L03514594 (>= 3.500.000, BD '3514594') tiene #9950.

/** Modelo global de la app (Postulaciones guarda todo en sap.ui.getCore().getModel()). */
const modelo = (frame: any, path: string) =>
  frame.evaluate((p: string) => (window as any).sap.ui.getCore().getModel().getProperty(p), path);

// CA01 – la nómina con o sin ceros identifica al usuario con un único registro.
for (const [nomina, postulacion] of [['L00556704', 9951], ['L03514594', 9950]] as const) {
  test(`CA01 ${nomina} se identifica y ve sus postulaciones (#${postulacion}) @hu2 @postulaciones @postulante`, async ({ asUser, openApp }) => {
    const page = await asUser(nomina);
    const frame = await openApp(page, 'postulaciones');
    await frame.waitForFunction(() => {
      const m = (window as any).sap.ui.getCore().getModel();
      return Array.isArray(m.getProperty('/postulaciones')) && m.getProperty('/postulaciones').length > 0;
    }, null, { timeout: 60_000 });
    const ids: number[] = (await modelo(frame, '/postulaciones')).map((p: any) => p.id ?? p.ID);
    expect(ids, `postulaciones visibles: ${ids.join(',')}`).toContain(postulacion);
    await expect(frame.locator('.sapMMessageBoxError')).toHaveCount(0);
  });
}

// CA02 – usuario sin Perfil Único: mensaje amigable, sin error técnico.
const MSG_SIN_PU = 'Por el momento, no encontramos tu información en Perfil Único. Te recomendamos contactar al administrador de la convocatoria o a Tec Services para recibir asistencia.';
for (const app of ['postulaciones', 'missubcomites', 'missubcomisionesvi']) {
  test(`CA02 sin Perfil Único ve el mensaje amigable en ${app} @hu2 @${app} @sinperfilunico`, async ({ as, openApp }) => {
    const page = await as('sinperfilunico');
    const frame = await openApp(page, app);
    const aviso = frame.locator('.sapMMessageBox');
    await expect(aviso).toBeVisible({ timeout: 30_000 });
    await expect(aviso).toContainText(MSG_SIN_PU);
    await expect(frame.locator('.sapMMessageBoxError'), 'no debe mostrar error técnico').toHaveCount(0);
  });
}

// CA03 – segunda postulación en la misma convocatoria: mensaje y sin alta.
test('CA03 no permite una segunda postulación en la convocatoria en curso @hu2 @postulaciones @postulante', async ({ asUser, openApp }) => {
  const page = await asUser('L00556704');
  const altas: string[] = [];
  await page.context().route(/postulaciones_create/, route => { altas.push(route.request().url()); return route.abort(); });

  const frame = await openApp(page, 'postulaciones', '&/postulacion');
  await frame.waitForFunction(() => {
    const t = (window as any).sap.ui.getCore().getModel().getProperty('/tipoPostulaciones');
    return Array.isArray(t) && t.length > 0;
  }, null, { timeout: 60_000 });
  const tipos: any[] = await modelo(frame, '/tipoPostulaciones');
  const conExistente = tipos.find(t => t.postulacionExistenteId);
  expect(conExistente, `tipoPostulaciones: ${JSON.stringify(tipos)}`).toBeTruthy();

  await frame.getByRole('button', { name: conExistente.name, exact: true }).first().click();
  const aviso = frame.locator('.sapMMessageBox');
  await expect(aviso).toBeVisible({ timeout: 15_000 });
  await expect(aviso).toContainText('Ya cuentas con una postulación registrada');
  expect(altas, 'no debe llamar a postulaciones_create').toHaveLength(0);
});

// CA04 – el ícono del Tec vuelve al menú principal desde un módulo.
test('CA04 el ícono del Tec lleva al menú principal @hu2 @postulaciones @postulante', async ({ asUser, openApp }) => {
  const page = await asUser('L00556704');
  await openApp(page, 'postulaciones', '&/postulacion/9951');
  const logo = page.locator('#shell-header-logo, [id$="-logo"], .sapUshellShellIco, ui5-shellbar [slot="logo"], img[alt*="Tecnol" i]').first();
  await expect(logo, 'no se encontró el logo en el header').toBeVisible({ timeout: 20_000 });
  await logo.click();
  await expect(page).toHaveURL(new RegExp(environment().url.replace(/[.?]/g, '\\$&') + '.*#Shell-home'), { timeout: 20_000 });
});

// CA05 / CA06 – PDF, Word y PowerPoint del expediente se abren en pestaña nueva, conservando
// el contenido, y el original se puede descargar sin afectar la navegación.
const FORMATOS: Record<string, RegExp> = { PDF: /\.pdf$/i, Word: /\.docx?$/i, PowerPoint: /\.pp(tx?|sx?)$/i };

/** Links de documentos del expediente abierto: id del control y datos de la fila. */
const documentos = (frame: any): Promise<any[]> => frame.evaluate(() => {
  const sap = (window as any).sap;
  return sap.ui.core.Element.registry.filter((c: any) =>
    c.getMetadata().getName() === 'sap.m.Link' && /\/archivos\/lista\//.test(c.getBindingContext()?.getPath() || ''))
    .map((c: any) => {
      const a = c.getBindingContext().getObject();
      return { linkId: c.getId(), id: a.id, nombre: a.nombre, gestor: a.gestor, claveDocumento: a.claveDocumento, secuencia: a.secuencia };
    }).filter((a: any) => a.id);
});

for (const [formato, patron] of Object.entries(FORMATOS)) {
  test(`CA05/CA06 documento ${formato} abre en pestaña nueva y permite descargar el original (#9951) @hu2 @postulaciones @postulante @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser('L00556704');
    const frame = await abrirPostulacion(page, openApp, 9951, { role: 'postulante' });
    const docs = await documentos(frame);
    const doc = docs.find(a => patron.test(String(a.nombre).trim()));
    test.skip(!doc, `la postulación #9951 no tiene documentos ${formato}: ${docs.map(a => a.nombre).join(', ')}`);

    const [pestania] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 30_000 }),
      frame.evaluate((id: string) => (window as any).sap.ui.getCore().byId(id).firePress(), doc.linkId),
    ]);
    // URL real del documento (si el host no resuelve, pestania.url() queda en chrome-error://).
    const destinos: string[] = [];
    pestania.on('request', r => { if (r.isNavigationRequest()) destinos.push(r.url()); });
    await pestania.waitForLoadState('domcontentloaded');
    expect(page.url(), 'la pestaña original no debe navegar').toContain('#Postulaciones-display');

    await expect.poll(async () => destinos.find(u => u !== 'about:blank') || pestania.url(),
      { timeout: 90_000, message: `documento: ${doc.nombre}` }).not.toBe('about:blank');
    const destino = destinos.find(u => u !== 'about:blank') || pestania.url();

    // El visor de Xtender vive en la red interna del Tec: desde browserless (cluster) no
    // resuelve, así que el contenido y la descarga no se pueden verificar acá.
    // La pestaña puede quedar en chrome-error:// o colgada en about:blank (DNS_PROBE_FINISHED_NXDOMAIN).
    const interno = /^https?:\/\/[^/]*\.tec\.mx\//.test(destino);
    test.skip(interno, `no verificable desde el cluster: visor interno del Tec (${interno ? new URL(destino).host : ''})`);

    // CA05: la pestaña muestra el contenido del documento.
    const pdfNativo = pestania.locator('embed[type="application/pdf"]');
    const descargar = pestania.getByRole('button', { name: /descargar/i });
    await expect(pdfNativo.or(descargar).first(), `documento ${doc.nombre} en ${pestania.url()}`).toBeVisible({ timeout: 60_000 });
    if (await pdfNativo.count()) return; // el visor nativo de PDF trae su propia descarga

    await expect(pestania.locator('.sapMDialog .sapMDialogScroll, .sapMDialog section').first()).not.toBeEmpty();
    // CA06: se descarga el archivo original y la navegación no cambia.
    const [descarga] = await Promise.all([pestania.waitForEvent('download', { timeout: 30_000 }), descargar.first().click()]);
    expect(descarga.suggestedFilename()).toBe(String(doc.nombre).trim());
    expect(page.url()).toContain('#Postulaciones-display');
  });
}

// CA06 – la descarga respeta los permisos: un postulante ajeno a la postulación no obtiene
// el documento. Solo lectura (pide el acceso al documento igual que la app).
test('CA06 un usuario sin relación con la postulación no accede al documento (#9951) @hu2 @postulaciones @postulante @faltante', async ({ asUser, openApp }) => {
  const duenio = await asUser('L00556704');
  const frameDuenio = await abrirPostulacion(duenio, openApp, 9951, { role: 'postulante' });
  const doc = (await documentos(frameDuenio))[0];
  expect(doc, 'la postulación #9951 no tiene documentos').toBeTruthy();
  await duenio.context().close();

  const ajeno = await asUser('L00003899');
  const frame = await openApp(ajeno, 'postulaciones');
  const respuesta = await frame.evaluate(async (a: any) => {
    const w = window as any;
    const base = w.sap.ui.require.toUrl('postulaciones');
    const xUser = JSON.stringify({ role: 'postulante', username: '00003899', lang: 'es' });
    const r = a.gestor === 'TECDOC'
      ? await fetch(`${base}/PERFIL_UNICO/documentos_obtener`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': xUser },
          body: JSON.stringify({ data: { id: a.id, postulacionId: 9951 } }) })
      : await fetch(`${base}/Xtender/colaboradores/L00556704/docente/documentos/url-documento/${a.claveDocumento}?secuencia=${a.secuencia}`,
          { headers: { Accept: 'application/vnd.api+json' } });
    const texto = await r.text();
    let json: any = null; try { json = JSON.parse(texto); } catch { /* no es JSON */ }
    const entregado = a.gestor === 'TECDOC'
      ? !!(json && json.result && (json.contenido || json.sasToken))
      : !!(r.ok && json?.included?.[0]?.attributes?.url);
    return { status: r.status, entregado, gestor: a.gestor || 'XTENDER' };
  }, doc);
  expect(respuesta.entregado, `documento ${doc.nombre}: ${JSON.stringify(respuesta)}`).toBe(false);
});

// CA01 – la misma nómina, con o sin ceros iniciales, identifica a un único usuario.
for (const [nomina, variantes] of [['L00556704', ['00556704', '556704']], ['L03514594', ['3514594', '03514594']]] as const) {
  test(`CA01 ${nomina} con y sin ceros iniciales es el mismo usuario @hu2 @postulaciones @postulante @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser(nomina);
    const frame = await openApp(page, 'postulaciones');
    const respuestas: any[] = await frame.evaluate(async (vs: readonly string[]) => {
      const w = window as any;
      const url = w.sap.ui.require.toUrl('postulaciones') + '/PERFIL_UNICO/usuario_get_data';
      const out = [];
      for (const username of vs) {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user': JSON.stringify({ role: '', username, lang: 'es' }) },
          body: JSON.stringify({ data: { username } }),
        });
        const j = await r.json().catch(() => null);
        out.push({ username, status: r.status, result: j?.result, message: j?.message, entity: j?.entity });
      }
      return out;
    }, variantes);
    for (const r of respuestas) expect(r.result, JSON.stringify({ ...r, entity: undefined })).toBe(true);
    expect(respuestas[1].entity, 'las dos formas devuelven el mismo registro').toEqual(respuestas[0].entity);
  });

  // …y opera los demás módulos de su launchpad sin error.
  for (const app of ['missubcomites', 'missubcomisionesvi']) {
    test(`CA01 ${nomina} opera ${app} sin error @hu2 @${app} @postulante @faltante`, async ({ asUser, openApp }) => {
      const page = await asUser(nomina);
      const frame = await openApp(page, app);
      await expect(frame.locator('.sapMMessageBoxError, .sapMDialogError')).toHaveCount(0);
    });
  }
}

// CA04 – desde cualquier módulo el ícono del Tec vuelve al menú principal.
const { project } = load();
for (const [app, hash] of [...(project.launchpad?.admin ?? []).map(a => [a, ''] as const), ['postulaciones', '?modo=admin'] as const]) {
  if (app === 'postulaciones' && !hash) continue; // cubierto por el caso CA04 de arriba
  test(`CA04 el ícono del Tec lleva al menú principal desde ${app}${hash} @hu2 @${app} @admin @faltante`, async ({ asUser, openApp }) => {
    const page = await asUser('L01472357');
    await openApp(page, app, hash);
    const logo = page.locator('#shell-header-logo, [id$="-logo"], .sapUshellShellIco, ui5-shellbar [slot="logo"], img[alt*="Tecnol" i]').first();
    await expect(logo, 'no se encontró el logo en el header').toBeVisible({ timeout: 20_000 });
    await logo.click();
    await expect(page).toHaveURL(new RegExp(environment().url.replace(/[.?]/g, '\\$&') + '.*#Shell-home'), { timeout: 20_000 });
  });
}
