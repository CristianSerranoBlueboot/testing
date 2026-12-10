import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../../../lib/fixtures';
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
