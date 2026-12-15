import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, connect, openAppIn } from '../../../lib/fixtures';
import { loggedPage } from '../../../lib/auth';
import { load } from '../../../lib/config';
import type { Frame, Page, Response } from 'playwright';
import { abrirPostulacion } from './lib/postulacion';

// HU4 (1.8.24-QA): portafolio de evidencias contra QA desplegado, con la vista tipo explorador.
// ESCRIBE datos: carga dos PDF en el portafolio del postulante (repositorio 48 de Tec.Doc), los
// usa en la postulación 10003 (convocatoria 81, etapa de carga abierta) y al final los da de baja.
const NOMINA = 'L00323246';
const POSTULACION = 10003;
const PDF = readFileSync(join(__dirname, 'fixtures', 'prueba-portafolio-hu4.pdf'));

test.describe.configure({ mode: 'serial' });

function capJson(r: Response) {
  return r.text().then(t => { try { return JSON.parse(t); } catch { return t; } }).catch(() => null);
}

function esCap(r: Response, accion: string) {
  return r.url().includes(`/PERFIL_UNICO/${accion}`) && r.request().method() !== 'OPTIONS';
}

function esperarCap(page: Page, accion: string) {
  return page.waitForResponse(r => esCap(r, accion), { timeout: 90_000 });
}

/** Espera n respuestas de la acción (la carga y el guardado llaman una vez por archivo). */
function esperarCapVeces(page: Page, accion: string, n: number) {
  const respuestas: Response[] = [];
  return new Promise<Response[]>((resolve, reject) => {
    const timer = setTimeout(() => { page.off('response', fn); reject(new Error(`${accion}: ${respuestas.length} de ${n} respuestas`)); }, 120_000);
    function fn(r: Response) {
      if (!esCap(r, accion)) return;
      respuestas.push(r);
      if (respuestas.length === n) { clearTimeout(timer); page.off('response', fn); resolve(respuestas); }
    }
    page.on('response', fn);
  });
}

// La 10003 abre con un error de datos de QA ya conocido («No se encuentra un representante con
// id 144») en un diálogo modal que tapa la pantalla.
async function abrir(page: Page, openApp: Parameters<typeof abrirPostulacion>[1]) {
  const frame = await abrirPostulacion(page, openApp, POSTULACION);
  const cerrar = frame.getByRole('button', { name: 'Cerrar', exact: true });
  // Aparece cuando termina de cargar el representante, a veces unos segundos después.
  if (await cerrar.first().waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
    await cerrar.first().click({ timeout: 10_000 });
  }
  return frame;
}

/** Despliega las listas de evidencias de Formación&Docencia hasta ver la del documento. */
async function abrirEvidencias(frame: Frame, nombre: string) {
  await frame.getByText(/^Formación&Docencia \(/).first().click();
  const link = frame.locator('a:visible, .sapMLnk:visible', { hasText: nombre });
  const listas = frame.getByText(/^\d+ evidencias? presentadas? en esta postulación$/).filter({ visible: true });
  const n = await listas.count();
  for (let i = 0; i < n && !(await link.count()); i++) {
    await listas.nth(i).click({ timeout: 15_000 });
    await frame.page().waitForTimeout(1500);
  }
}

/** Abre «Desde mi portafolio» y espera el explorador (árbol de carpetas y documentos). */
async function abrirPortafolio(frame: Frame) {
  await frame.getByText(/^Formación&Docencia \(/).first().click({ timeout: 30_000 });
  await frame.locator('button:visible', { hasText: /Agregar evidencia/ }).first().click({ timeout: 30_000 });
  await frame.getByText('Desde mi portafolio').first().click({ timeout: 30_000 });
  await frame.locator('.portafolioExplorador .sapUiTableColHdrCnt').first().waitFor({ timeout: 90_000 });
}

/** Busca en el portafolio: el árbol deja solo las carpetas con documentos que coinciden. */
async function buscar(frame: Frame, texto: string) {
  await frame.getByPlaceholder('Buscar en mi portafolio').fill(texto);
  await frame.page().waitForTimeout(800);
}

/** Fila del explorador con el documento. */
function fila(frame: Frame, nombre: string) {
  return frame.locator('.portafolioExplorador .sapUiTableCtrl tr', { hasText: nombre });
}

async function confirmar(frame: Frame, nombres: string[]) {
  const conf = frame.locator('[role=alertdialog]:visible, [role=dialog]:visible').last();
  // Confirmación opcional: si no aparece un diálogo con alguno de esos botones, sigue.
  for (let i = 0; i < 10; i++) {
    for (const n of nombres) {
      const bt = conf.getByRole('button', { name: n, exact: true });
      if (await bt.count()) { await bt.first().click(); return n; }
    }
    await conf.page().waitForTimeout(500);
  }
  return 'sin confirmación';
}

// Browserless corta la sesión a los 5 min: el flujo va en tres tests en serie con los mismos documentos.
// Si un test posterior falla por el ambiente, se reanuda con E2E_HU4_BASE=<prefijo que imprimió el
// primero> y -g "dar de baja|no vigente": la baja toma todo lo vigente que empiece con el prefijo.
const base = process.env.E2E_HU4_BASE || `e2e-hu4-${Date.now()}`;
const nombres = [`${base}-a.pdf`, `${base}-b.pdf`];
const dadosDeBaja: string[] = [];

test('portafolio: cargar varios en un nodo intermedio, marcarlos, verlos pendientes y guardarlos @hu4 @postulaciones', async ({ asUser, openApp }) => {
  console.log('prefijo de los documentos:', base);
  const page = await asUser(NOMINA);
  const errores: string[] = [];
  page.on('pageerror', e => errores.push(e.message));
  let frame = await abrir(page, openApp);

  // 1. Abre el portafolio (concilia con Tec.Doc).
  const listar = esperarCap(page, 'portafolio_listar');
  await abrirPortafolio(frame);
  expect((await listar).status()).toBe(200);

  // 2. «Cargar documento»: elige «Docencia» (tiene hijos) y sube los dos archivos juntos.
  await frame.getByRole('button', { name: 'Cargar documento' }).click();
  const popup = frame.locator('.portafolioCarga');
  await popup.waitFor({ timeout: 30_000 });
  await popup.locator('.portafolioCargaCarpetas').getByText('Docencia', { exact: true }).first().click();
  await expect(popup.locator('.portafolioCargaDestino')).toContainText('Docencia');
  await popup.locator('input[type=file]').setInputFiles(nombres.map(name => ({ name, mimeType: 'application/pdf', buffer: PDF })));
  await expect(popup.locator('.portafolioCargaArchivos li')).toHaveCount(2, { timeout: 15_000 });
  const cargas = esperarCapVeces(page, 'portafolio_cargar', 2);
  await frame.getByRole('button', { name: 'Subir', exact: true }).click();
  for (const r of await cargas) {
    console.log('portafolio_cargar', r.status(), JSON.stringify(await capJson(r)).slice(0, 200));
    expect(r.status()).toBe(200);
  }
  // Sin errores el popup se cierra y el explorador se recarga con los nuevos.
  await expect(popup).toHaveCount(0, { timeout: 30_000 });

  // 3. Busca los dos y los marca con «Marcar todos».
  await buscar(frame, base);
  for (const n of nombres) await expect(fila(frame, n)).toHaveCount(1, { timeout: 60_000 });
  await frame.locator('.portafolioExplorador .sapUiTableColHdrCnt .sapMCb').first().click();
  const seleccionar = frame.getByRole('button', { name: 'Seleccionar para la postulación (2)' });
  await expect(seleccionar).toBeEnabled();
  await seleccionar.click();
  await expect(frame.locator('.portafolioExplorador')).toHaveCount(0, { timeout: 30_000 });

  // 4. Pendientes en el inciso: se abren desde el portafolio antes de guardar.
  await abrirEvidencias(frame, nombres[0]);
  const item = frame.locator('li:visible', { hasText: nombres[0] }).last();
  await expect(item.locator('cite')).toHaveText('pendiente de subir');
  const obtenerPendiente = esperarCap(page, 'portafolio_obtener');
  await item.locator('a, .sapMLnk').first().click();
  expect((await obtenerPendiente).status()).toBe(200);
  for (const p of page.context().pages()) if (p !== page) await p.close();

  // 5. Guarda: la CAP relaciona cada documento sin copiarlo.
  const usos = esperarCapVeces(page, 'portafolio_usar', 2);
  await frame.getByRole('button', { name: 'Guardar' }).last().click();
  console.log('confirmación guardar:', await confirmar(frame, ['Aceptar', 'Sí', 'Guardar', 'OK']));
  for (const r of await usos) {
    console.log('portafolio_usar', r.status(), JSON.stringify(await capJson(r)).slice(0, 200));
    expect(r.status()).toBe(200);
  }

  // 6. Recarga la postulación y abre la evidencia guardada desde el expediente (Tec.Doc).
  frame = await abrir(page, openApp);
  await abrirEvidencias(frame, nombres[0]);
  const obtener = esperarCap(page, 'documentos_obtener');
  await frame.locator('a:visible, .sapMLnk:visible', { hasText: nombres[0] }).first().click();
  const rObtener = await obtener;
  console.log('documentos_obtener', rObtener.status(), JSON.stringify(await capJson(rObtener)).slice(0, 150));
  expect(rObtener.status()).toBe(200);
  for (const p of page.context().pages()) if (p !== page) await p.close();
  expect(errores).toEqual([]);
});

test('portafolio: ya seleccionados marcados, dar de baja y dejan de listarse @hu4 @postulaciones', async ({ asUser, openApp }) => {
  const page = await asUser(NOMINA);
  const frame = await abrir(page, openApp);
  const listar = esperarCap(page, 'portafolio_listar');
  await abrirPortafolio(frame);
  expect((await listar).status()).toBe(200);
  await buscar(frame, base);
  const links = frame.locator('.portafolioExplorador .sapUiTableCtrl tr .sapMLnk');
  await expect(links.first()).toBeVisible({ timeout: 30_000 });
  const enPortafolio = (await links.allInnerTexts()).map(t => t.trim()).filter(t => t.startsWith(base));
  console.log('vigentes con el prefijo:', enPortafolio);
  expect(enPortafolio.length).toBeGreaterThan(0);

  // Ya están en el inciso: aparecen como «Ya seleccionado», con la casilla deshabilitada.
  for (const n of enPortafolio) {
    await expect(fila(frame, n)).toContainText('Ya seleccionado', { timeout: 60_000 });
    await expect(fila(frame, n).locator('.sapMCb').first()).toHaveAttribute('aria-disabled', 'true');
  }

  // 7. Los da de baja de a uno: el árbol se refresca solo y el portafolio sigue abierto.
  for (const n of enPortafolio) {
    await fila(frame, n).locator('button[title="Dar de baja"]').click();
    const baja = esperarCap(page, 'portafolio_baja');
    await confirmar(frame, ['OK', 'Aceptar', 'Sí']);
    const rBaja = await baja;
    console.log('portafolio_baja', rBaja.status(), JSON.stringify(await capJson(rBaja)).slice(0, 200));
    expect(rBaja.status()).toBe(200);
    await expect(fila(frame, n)).toHaveCount(0, { timeout: 30_000 });
    dadosDeBaja.push(n);
  }
  // Con la búsqueda puesta y sin documentos, el árbol queda vacío con su mensaje.
  await expect(frame.getByText('No hay documentos que coincidan con la búsqueda.').filter({ visible: true })).toHaveCount(1, { timeout: 30_000 });
});

test('portafolio: la evidencia dada de baja sigue en la postulación con el mensaje de no vigente @hu4 @postulaciones', async ({ asUser, openApp }) => {
  const page = await asUser(NOMINA);
  // 8. La relación sigue en la postulación y al abrirla sale el mensaje de no vigente.
  const frame = await abrir(page, openApp);
  const nombre = dadosDeBaja[0] ?? nombres[0];
  await abrirEvidencias(frame, nombre);
  await frame.locator('a:visible, .sapMLnk:visible', { hasText: nombre }).first().click();
  await expect(frame.getByText('El documento ya no se encuentra vigente para su consulta.')).toBeVisible({ timeout: 60_000 });
});


// ---------------------------------------------------------------------------------------------
// Admin on someone else's application (QA incidents of 14/12, fixed in 1.8.25-QA): the admin
// enters through «Postulaciones (Admin)», switches to the applicant role and uses the owner's
// portfolio, never his own. Writes one document in the owner's portfolio and removes it at the
// end; if a test fails, afterAll does the cleanup.
const ADMIN = 'L01472357';
const OWNER_NOMINA = NOMINA.slice(1); // the model keeps the nomina without the leading «L»
// Documents in the admin's own QA portfolio: they must never show up in the owner's.
const ADMIN_OWN_DOCS = ['Proyecto Style Haven.docx', 'HU pendientes.docx', 'Plantilla carga masiva representantes.xlsx'];
const adminDoc = `${process.env.E2E_HU4_ADMIN_BASE || `e2e-hu4-admin-${Date.now()}`}.pdf`;
const adminState = { uploaded: false, removedFromItem: false, deactivated: false, docId: 0, adminSeenIds: [] as number[] };

type PortfolioDoc = { id: number; nombre: string; usos: number };

function requestData(r: Response) {
  try { return JSON.parse(r.request().postData() || '{}').data ?? {}; } catch { return {}; }
}

/** The browserless context ignores the viewport of newContext: set it through CDP. */
async function setViewport(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
}

/**
 * Closes the QA data error dialogs («representante con id 144»): after the role switch they can
 * be stacked, so the top one (last) goes first.
 */
async function closeErrorDialogs(frame: Frame) {
  const close = frame.locator('.sapMDialog:visible').getByRole('button', { name: 'Cerrar', exact: true });
  for (let i = 0; i < 4; i++) {
    const visible = await close.last().waitFor({ state: 'visible', timeout: i ? 3_000 : 10_000 }).then(() => true, () => false);
    if (!visible) return;
    await close.last().click({ timeout: 10_000 });
    await frame.page().waitForTimeout(500);
  }
}

/** Opens the application as admin («?modo=admin»), switched to the applicant role. */
async function openAsAdmin(page: Page, openApp: Parameters<typeof abrirPostulacion>[1]) {
  await setViewport(page);
  const frame = await abrirPostulacion(page, openApp, POSTULACION, { admin: true, role: 'postulante' });
  await closeErrorDialogs(frame);
  const model = await frame.evaluate(() => {
    const m = (window as any).sap.ui.getCore().getModel();
    return { role: m.getProperty('/user/role'), override: m.getProperty('/override'), owner: m.getProperty('/userPostulacion/nomina') };
  });
  expect(model).toEqual({ role: 'postulante', override: true, owner: OWNER_NOMINA });
  return frame;
}

/** Expands the evidence panels whose list holds the document and removes it from the item (X). */
async function removeFromItem(frame: Frame, name: string) {
  await frame.getByText(/^Formación&Docencia \(/).first().click({ timeout: 30_000 });
  await frame.page().waitForTimeout(1500);
  const lists = await frame.evaluate(n => {
    const reg = (window as any).sap.ui.core.Element.registry;
    const found = reg.filter((el: any) => el.isA?.('sap.m.List') && el.getItems().some((i: any) => i.getBindingContext()?.getObject()?.nombre === n));
    for (const l of found) {
      let p = l.getParent();
      while (p && !p.isA('sap.m.Panel')) p = p.getParent();
      p?.setExpanded(true);
    }
    return found.length;
  }, name);
  if (!lists) return false;
  const item = frame.locator('li.sapMLIB:visible', { hasText: name });
  await item.first().waitFor({ timeout: 15_000 });
  await item.first().locator('.sapMLIBImgDel, button').last().click();
  await confirmar(frame, ['OK', 'Aceptar']);
  const removed = frame.page().waitForResponse(r => esCap(r, 'documentos_eliminar'), { timeout: 90_000 });
  await frame.getByRole('button', { name: 'Guardar' }).last().click();
  await confirmar(frame, ['Aceptar', 'Sí', 'Guardar', 'OK']);
  const r = await removed;
  console.log('documentos_eliminar', r.status(), JSON.stringify(await capJson(r)).slice(0, 200));
  expect(r.status()).toBe(200);
  expect(requestData(r).postulacionId).toBe(POSTULACION);
  return true;
}

/** In the open portfolio explorer, deactivates every document named `name`. Returns how many. */
async function deactivate(frame: Frame, name: string) {
  await buscar(frame, name);
  await fila(frame, name).first().waitFor({ timeout: 30_000 }).catch(() => {});
  const count = await fila(frame, name).count();
  for (let i = 0; i < count; i++) {
    const baja = esperarCap(frame.page(), 'portafolio_baja');
    await fila(frame, name).first().locator('button[title="Dar de baja"]').click();
    await confirmar(frame, ['OK', 'Aceptar', 'Sí']);
    const r = await baja;
    console.log('portafolio_baja', r.status(), JSON.stringify(await capJson(r)).slice(0, 200));
    expect(r.status()).toBe(200);
    await expect(fila(frame, name)).toHaveCount(count - i - 1, { timeout: 30_000 });
  }
  return count;
}

test('admin portfolio: lists the owner\'s documents, uploads one and saves it in the file @hu4 @postulaciones @admin', async ({ asUser, openApp }) => {
  console.log('admin document:', adminDoc);
  const page = await asUser(ADMIN);
  const frame = await openAsAdmin(page, openApp);

  // 1. The list goes with the application id and shows the owner's portfolio, not the admin's.
  const listar = esperarCap(page, 'portafolio_listar');
  await abrirPortafolio(frame);
  const rList = await listar;
  expect(rList.status()).toBe(200);
  expect(requestData(rList).postulacionId).toBe(POSTULACION);
  const docs: PortfolioDoc[] = (await capJson(rList))?.documentos ?? [];
  console.log('portafolio_listar (admin):', docs.map(d => d.nombre));
  adminState.adminSeenIds = docs.map(d => d.id);
  for (const own of ADMIN_OWN_DOCS) {
    expect(docs.map(d => d.nombre)).not.toContain(own);
    await expect(fila(frame, own)).toHaveCount(0);
  }

  // 2. Uploads a PDF in «Docencia», selects it and saves: one relation, no «document not found».
  await frame.getByRole('button', { name: 'Cargar documento' }).click();
  const popup = frame.locator('.portafolioCarga');
  await popup.waitFor({ timeout: 30_000 });
  await popup.locator('.portafolioCargaCarpetas').getByText('Docencia', { exact: true }).first().click();
  await popup.locator('input[type=file]').setInputFiles([{ name: adminDoc, mimeType: 'application/pdf', buffer: PDF }]);
  await expect(popup.locator('.portafolioCargaArchivos li')).toHaveCount(1, { timeout: 15_000 });
  const carga = esperarCap(page, 'portafolio_cargar');
  adminState.uploaded = true;
  await frame.getByRole('button', { name: 'Subir', exact: true }).click();
  const rCarga = await carga;
  const carga_ = await capJson(rCarga);
  console.log('portafolio_cargar', rCarga.status(), JSON.stringify(carga_).slice(0, 200));
  expect(rCarga.status()).toBe(200);
  expect(requestData(rCarga).postulacionId).toBe(POSTULACION);
  adminState.docId = carga_?.id;
  await expect(popup).toHaveCount(0, { timeout: 30_000 });

  await buscar(frame, adminDoc);
  await expect(fila(frame, adminDoc)).toHaveCount(1, { timeout: 60_000 });
  await fila(frame, adminDoc).locator('.sapMCb').first().click();
  await frame.getByRole('button', { name: 'Seleccionar para la postulación (1)' }).click();
  await expect(frame.locator('.portafolioExplorador')).toHaveCount(0, { timeout: 30_000 });

  const usar = esperarCap(page, 'portafolio_usar');
  await frame.getByRole('button', { name: 'Guardar' }).last().click();
  await confirmar(frame, ['Aceptar', 'Sí', 'Guardar', 'OK']);
  const rUsar = await usar;
  const usar_ = await capJson(rUsar);
  console.log('portafolio_usar', rUsar.status(), JSON.stringify(usar_).slice(0, 200));
  expect(rUsar.status()).toBe(200);
  expect(requestData(rUsar)).toMatchObject({ postulacionId: POSTULACION, documentos: [adminState.docId] });
  expect(usar_).toMatchObject({ result: true, agregados: 1 });
  await page.waitForTimeout(4000);
  await expect(frame.getByText(/No se encuentra el documento/).filter({ visible: true })).toHaveCount(0);
});

test('admin portfolio: the owner sees the document in his portfolio with one use @hu4 @postulaciones @admin', async ({ asUser, openApp }) => {
  expect(adminState.docId, 'the upload test did not run').toBeTruthy();
  const page = await asUser(NOMINA);
  await setViewport(page);
  const frame = await abrir(page, openApp);
  const listar = esperarCap(page, 'portafolio_listar');
  await abrirPortafolio(frame);
  const rList = await listar;
  expect(rList.status()).toBe(200);
  const docs: PortfolioDoc[] = (await capJson(rList))?.documentos ?? [];
  console.log('portafolio_listar (owner):', docs.map(d => `${d.nombre} (${d.usos})`));
  expect(docs.find(d => d.id === adminState.docId)).toMatchObject({ nombre: adminDoc, usos: 1 });
  // What the admin saw is the owner's portfolio.
  expect(docs.map(d => d.id).sort()).toEqual([...adminState.adminSeenIds, adminState.docId].sort());
  await buscar(frame, adminDoc);
  await expect(fila(frame, adminDoc)).toContainText('Ya seleccionado', { timeout: 60_000 });
});

test('admin portfolio: removes the document from the item and saves as admin @hu4 @postulaciones @admin', async ({ asUser, openApp }) => {
  expect(adminState.uploaded, 'the upload test did not run').toBe(true);
  const page = await asUser(ADMIN);
  const frame = await openAsAdmin(page, openApp);
  expect(await removeFromItem(frame, adminDoc)).toBe(true);
  adminState.removedFromItem = true;
});

test('admin portfolio: deactivates the document and the owner\'s portfolio no longer has it @hu4 @postulaciones @admin', async ({ asUser, openApp }) => {
  expect(adminState.uploaded, 'the upload test did not run').toBe(true);
  const page = await asUser(ADMIN);
  const frame = await openAsAdmin(page, openApp);
  await abrirPortafolio(frame);
  expect(await deactivate(frame, adminDoc)).toBe(1);
  adminState.deactivated = true;

  // The owner's own session: the document is gone from his portfolio.
  const owner = await asUser(NOMINA);
  await setViewport(owner);
  const ownerFrame = await abrir(owner, openApp);
  const listar = esperarCap(owner, 'portafolio_listar');
  await abrirPortafolio(ownerFrame);
  const docs: PortfolioDoc[] = (await capJson(await listar))?.documentos ?? [];
  expect(docs.map(d => d.nombre)).not.toContain(adminDoc);
});

// Cleanup when a test above failed: removes the relation and deactivates the document as admin.
test.afterAll(async ({}, testInfo) => {
  if (!adminState.uploaded || (adminState.removedFromItem && adminState.deactivated)) return;
  testInfo.setTimeout(4 * 60 * 1000);
  console.log('cleanup of', adminDoc, JSON.stringify(adminState));
  const browser = await connect();
  try {
    const admin = load().project.users.find(u => u.nomina === ADMIN)!;
    const page = await loggedPage(browser, admin);
    let frame = await openAsAdmin(page, openAppIn);
    if (!adminState.removedFromItem) {
      const removed = await removeFromItem(frame, adminDoc).catch(e => { console.log('cleanup: remove failed', e.message); return false; });
      console.log('cleanup: removed from item:', removed);
      frame = await openAsAdmin(page, openAppIn);
    }
    if (!adminState.deactivated) {
      await abrirPortafolio(frame);
      console.log('cleanup: deactivated:', await deactivate(frame, adminDoc));
    }
  } finally {
    await browser.close().catch(() => {});
  }
});
