import { test, expect } from '../../../lib/fixtures';
import type { Frame, Page } from 'playwright';

// HU3, tanda 3 (1.8.22-QA): comisionesvi, reglamentos y postulaciones, probadas contra QA SIN
// modificar datos: los servicios que escriben se bloquean (abort) y se cuentan.
const ESCRITURA = /PERFIL_UNICO\/(comisiones_vit_(import|save|delete|auto_create)\w*|reglamentos_(duplicate|save|delete|update|insert)\w*)/;

async function bloquearEscrituras(page: Page) {
  const bloqueadas: { url: string; body: any }[] = [];
  await page.route(ESCRITURA, async route => {
    let body: any = route.request().postData();
    try { body = JSON.parse(body); } catch { /* texto */ }
    bloqueadas.push({ url: route.request().url().replace(/\?.*/, '').replace(/.*PERFIL_UNICO\//, ''), body });
    await route.abort();
  });
  return bloqueadas;
}

/** Errores de JavaScript sin capturar en la página o en sus frames. */
function erroresJs(page: Page) {
  const errores: string[] = [];
  page.on('pageerror', e => errores.push(e.message));
  return errores;
}

/** Ejecuta `fn` en el frame con el controller de la vista cuyo nombre termina en `vista`. */
function conController<T>(frame: Frame, vista: string, fn: string, arg?: unknown): Promise<T> {
  return frame.evaluate(async ({ vista, fn, arg }) => {
    const sap = (window as any).sap;
    const buscar = () => sap.ui.core.Element.registry.filter((e: any) =>
      e.isA('sap.ui.core.mvc.View') && String(e.getViewName()).endsWith(vista.includes('.') ? vista : '.' + vista))[0];
    let view = buscar();
    for (let i = 0; !view && i < 40; i++) { await new Promise(r => setTimeout(r, 250)); view = buscar(); }
    if (!view) throw new Error('No encontré la vista ' + vista);
    // eslint-disable-next-line no-new-func
    return await new Function('ctrl', 'arg', 'sap', `return (async () => { ${fn} })()`)(view.getController(), arg, sap);
  }, { vista, fn, arg }) as Promise<T>;
}

const CAPTURA = `
  const out = { errores: [], infos: [] };
  ctrl.showError = (m) => out.errores.push(String(m && m.message || m));
  ctrl.showInformation = (m) => out.infos.push(String(m));
  const esperar = async (listo) => { for (let i = 0; i < 80 && !listo(); i++) await new Promise(r => setTimeout(r, 250)); };
`;

// Solo el admin de posgrado tiene el tile de comisionesvi en QA.
test('comisionesvi: carga masiva de representantes lee el Excel con arrayBuffer @hu3 @comisionesvi', async ({ asUser, openApp }) => {
  const page = await asUser('L00389726');
  const bloqueadas = await bloquearEscrituras(page);
  const errores = erroresJs(page);
  const frame = await openApp(page, 'comisionesvi');
  const out = await conController<any>(frame, 'Master', `${CAPTURA}
    const ws = XLSX.utils.aoa_to_sheet([['Nómina'], ['L00000001'], ['00000002'], ['L00000003']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Representantes');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    ctrl.cargaMasivaRepresentante = (r) => { out.leido = r; };
    ctrl.uploadFileCargaMasivaRepresentante = new File([buf], 'prueba.xlsx');
    ctrl.readExcel();
    await esperar(() => out.leido || out.errores.length);
    try { ctrl.closeBusyDialog(); } catch (e) {}
    return out;`);
  console.log('comisionesvi', JSON.stringify(out));
  expect(out.errores).toEqual([]);
  expect(out.leido?.data?.length).toBe(3);
  expect(bloqueadas).toEqual([]);
  expect(errores).toEqual([]);
});

// notas.md (16/11): el onClose del MessageBox usa su propio `this` para busyTarget. Si UI5 lo
// llamara sin contexto, la duplicación tiraría TypeError antes de pedir el servicio.
test('reglamentos: Duplicar reglamento pide el servicio con el id (sin enviarlo) @hu3 @reglamentos', async ({ as, openApp }) => {
  const page = await as('admin');
  const bloqueadas = await bloquearEscrituras(page);
  const errores = erroresJs(page);
  const frame = await openApp(page, 'reglamentos');
  const id = await conController<any>(frame, 'Master', `
    for (let i = 0; i < 80 && !(ctrl.get('/reglamentos') || []).length; i++) await new Promise(r => setTimeout(r, 250));
    const r = (ctrl.get('/reglamentos') || [])[0];
    if (!r) return null;
    ctrl.getRouter().navTo('reglamento', { id: r.id });
    return r.id;`);
  expect(id, 'QA no tiene reglamentos').not.toBeNull();
  await conController<any>(frame, 'Reglamento', `
    for (let i = 0; i < 80 && String(ctrl.id) !== String(arg); i++) await new Promise(r => setTimeout(r, 250));
    ctrl.onDuplicarReglamentoPress();`, id);
  const dialogo = frame.locator('.sapMMessageBox');
  await expect(dialogo).toBeVisible({ timeout: 15_000 });
  await expect(dialogo).toContainText('Duplicar reglamento');
  await dialogo.getByRole('button', { name: /^(OK|Aceptar)$/ }).click();
  await expect.poll(() => bloqueadas.length, { timeout: 15_000 }).toBe(1);
  console.log('reglamentos', JSON.stringify({ id, bloqueadas, errores }));
  expect(bloqueadas[0].url).toBe('reglamentos_duplicate_reglamento');
  expect(String(bloqueadas[0].body?.data?.id ?? bloqueadas[0].body?.id)).toBe(String(id));
  expect(errores).toEqual([]);
});

// visor.js (HU3): la pestaña nueva solo acepta y envía mensajes del origen de la app.
test('postulaciones: un archivo sin guardar se abre en el visor de pestaña nueva @hu3 @postulaciones', async ({ as, openApp }) => {
  const page = await as('postulante');
  const errores = erroresJs(page);
  const frame = await openApp(page, 'postulaciones');
  const popup = page.context().waitForEvent('page', { timeout: 30_000 });
  await frame.evaluate(async () => {
    const sap = (window as any).sap;
    const svc: any = await new Promise((res, rej) => sap.ui.require(['postulaciones/services/FilePreviewService'], res, rej));
    const texto = 'Prueba del visor de HU3';
    svc.abrirEnPestania({ nombre: 'prueba-visor.txt', contenido: 'data:text/plain;base64,' + btoa(texto), size: texto.length, mimeType: 'text/plain' });
  });
  const visor = await popup;
  await visor.waitForLoadState('domcontentloaded');
  expect(visor.url()).toMatch(/visor\.html#v\d+-\d+$/);
  await expect.poll(() => visor.evaluate(() =>
    Array.from(document.querySelectorAll('textarea')).map(t => (t as HTMLTextAreaElement).value).join('') + document.body.innerText,
  ), { timeout: 30_000 }).toContain('Prueba del visor de HU3');
  await expect(visor.getByText('ya no está disponible')).toHaveCount(0);
  console.log('postulaciones visor', JSON.stringify({ url: visor.url(), errores }));
  expect(errores).toEqual([]);
  await visor.close();
});
