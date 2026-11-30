import { test, expect } from '../../../lib/fixtures';
import type { Frame, Page } from 'playwright';

// HU3, tanda 2 (1.8.20-QA): los cambios de comportamiento de administradores, convocatorias,
// representantes y matrizarticulos, probados contra QA SIN modificar datos: se llama a las
// funciones del controller con datos armados en el navegador y los servicios que escriben
// se bloquean (abort) y se cuentan.
const ESCRITURA = /PERFIL_UNICO\/(convocatorias_subir_ecoa|convocatorias_subir_desempenio|representantes_import_representantes|articulos_save_evaluaciones|administradores_(save|delete|insert|update|asignar)\w*)/;

async function bloquearEscrituras(page: Page) {
  const bloqueadas: { url: string; body: any }[] = [];
  await page.route(ESCRITURA, async route => {
    let body: any = route.request().postData();
    try { body = JSON.parse(body); } catch { /* texto */ }
    bloqueadas.push({ url: route.request().url().replace(/\?.*/, ''), body });
    await route.abort();
  });
  return bloqueadas;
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

// Captura showError/showInformation del controller y espera a que `listo()` sea verdadero.
const CAPTURA = `
  const out = { errores: [], infos: [] };
  ctrl.showError = (m) => out.errores.push(String(m && m.message || m));
  ctrl.showInformation = (m) => out.infos.push(String(m));
  const esperar = async (listo) => { for (let i = 0; i < 80 && !listo(); i++) await new Promise(r => setTimeout(r, 250)); };
`;

test('representantes: carga masiva lee el Excel con arrayBuffer @hu3 @representantes', async ({ as, openApp }) => {
  const page = await as('admin');
  const bloqueadas = await bloquearEscrituras(page);
  const frame = await openApp(page, 'representantes');
  const out = await conController<any>(frame, 'Master', `${CAPTURA}
    const ws = XLSX.utils.aoa_to_sheet([
      ['Nómina', 'Capacidad de representados', 'Sede_id'],
      ['L00000001', 3, 1],
      ['00000002', 5, 1],
    ]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Representantes');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    ctrl.cargaMasiva = (r) => { out.leido = r; };
    ctrl.uploadFileCargaMasiva = new File([buf], 'prueba.xlsx');
    ctrl.readExcel();
    await esperar(() => out.leido || out.errores.length);
    try { ctrl.closeBusyDialog && ctrl.closeBusyDialog(); } catch (e) {}
    return out;`);
  console.log('representantes', JSON.stringify(out));
  expect(out.errores).toEqual([]);
  expect(out.leido?.data?.length).toBe(2);
  expect(bloqueadas).toEqual([]);
});

test('convocatorias: desempeño lee el Excel (con fechas) con arrayBuffer @hu3 @convocatorias', async ({ as, openApp }) => {
  const page = await as('admin');
  const bloqueadas = await bloquearEscrituras(page);
  const frame = await openApp(page, 'convocatorias');
  const out = await conController<any>(frame, 'Master', `${CAPTURA}
    const d = (s) => new Date(s + 'T00:00:00');
    const ws = XLSX.utils.aoa_to_sheet([
      ['Nómina', 'Clasificación 1', 'Fecha inicio 1', 'Fecha fin 1', 'Fuente 1', 'Clasificación 2', 'Fecha inicio 2', 'Fecha fin 2', 'Fuente 2'],
      ['L00000001', 'A', d('2024-01-15'), d('2025-01-14'), 'Prueba'],
      ['00000002', 'B', d('2023-08-01'), d('2024-07-31'), 'Prueba', 'C', d('2024-08-01'), d('2025-07-31'), 'Prueba'],
      ['L00000001', 'A', d('2024-01-15'), d('2025-01-14'), 'Repetida'],
    ], { cellDates: true });
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Desempeño');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    for (const k of Object.keys(Object.getPrototypeOf(ctrl))) {
      if (/^subirDesempe/.test(k)) ctrl[k] = (r) => { out.leido = r; };
    }
    ctrl.uploadFileDesempenio = new File([buf], 'prueba.xlsx');
    ctrl.readExcelDesempenio(-1, 2);
    await esperar(() => out.leido || out.errores.length);
    try { ctrl.closeBusyDialog && ctrl.closeBusyDialog(); } catch (e) {}
    if (out.leido) out.leido.data = out.leido.data.map((r) => ({ ...r, fechaInicio1: String(r.fechaInicio1), fechaFin2: String(r.fechaFin2) }));
    return out;`);
  console.log('convocatorias', JSON.stringify(out));
  expect(out.errores).toEqual([]);
  expect(out.leido?.data?.length).toBe(2);
  expect(out.leido?.repeated).toBe(1);
  expect(out.leido.data[0].nomina).toBe('00000001'.replace(/^0+/, ''));
  expect(out.leido.data[0].fechaInicio1).toContain('2024');
  expect(bloqueadas).toEqual([]);
});

test('administradores: Revisar estatus consulta BTP y muestra el resultado @hu3 @administradores', async ({ as, openApp }) => {
  const page = await as('admin');
  const bloqueadas = await bloquearEscrituras(page);
  const frame = await openApp(page, 'administradores');
  const out = await conController<any>(frame, 'Master', `${CAPTURA}
    ctrl.revisarEstatus(arg);
    await esperar(() => out.errores.length || out.infos.length);
    return out;`, '01472357');
  console.log('administradores', JSON.stringify(out));
  const mensajes = [...out.infos, ...out.errores].join(' | ');
  expect(mensajes).toMatch(/L01472357|BTP/);
  expect(mensajes).not.toMatch(/undefined|is not a function|Cannot read/);
  expect(bloqueadas).toEqual([]);
});

// Pendiente (24/11): en QA la Master no carga datos. El CAP devuelve `tipo_postulaciones` como
// {value: [...]} y `avenidas_get_select`/`categorias_get_select` como UN objeto suelto; el front
// espera arrays (antes quedaban vacías en silencio, ahora el for…of tira "e is not iterable").
// Además la app no tiene tile en el launchpad de QA para ningún admin. Ver notas.md.
test.fixme('matrizarticulos: la evaluación valida y arma el guardado sin enviarlo @hu3 @matrizarticulos', async ({ as, openApp }) => {
  const page = await as('admin');
  const bloqueadas = await bloquearEscrituras(page);
  // matrizarticulos no tiene tile en el launchpad de QA para ningún admin (24/11) y sola no arranca
  // fuera del launchpad: se carga su componente desde el html5-repo dentro de otra app (comites).
  const frame = await openApp(page, 'comites');
  await frame.evaluate(async () => {
    const sap = (window as any).sap;
    const c = await sap.ui.core.Component.create({ name: 'matrizarticulos', url: '/clasificacion-docente.matrizarticulos', manifest: true });
    new sap.ui.core.ComponentContainer({ component: c, height: '100%' }).placeAt(document.body, 'only');
  });
  // Elige el primer tipo/avenida/categoría con datos y navega a la evaluación.
  const filtro = await conController<any>(frame, 'matrizarticulos.view.Master', `
    for (let i = 0; i < 80 && !(ctrl.get('/tipoPostulaciones') || []).length; i++) await new Promise(r => setTimeout(r, 250));
    const tipos = ctrl.get('/tipoPostulaciones') || [];
    for (const t of tipos) {
      const tipoId = t.key ?? t.id;
      ctrl.set('/filter/tipoPostulacionId', tipoId);
      ctrl.setSelectListData(tipoId);
      const av = (ctrl.get('/avenidasPorTipo') || [])[0], ca = (ctrl.get('/categoriasPorTipo') || [])[0];
      if (av && ca) {
        ctrl.set('/filter/avenidaId', av.key ?? av.id);
        ctrl.set('/filter/categoriaId', ca.key ?? ca.id);
        ctrl.onEvaluacionConvocatoriaPress();
        return ctrl.get('/filter');
      }
    }
    return { tipos: tipos.length };`);
  console.log('matrizarticulos filtro', JSON.stringify(filtro));
  expect(filtro.avenidaId).toBeTruthy();

  const out = await conController<any>(frame, 'matrizarticulos.view.Evaluacion', `${CAPTURA}
    await esperar(() => (ctrl.get('/evaluacion/articulos') || []).length);
    const original = ctrl.get('/evaluacion');
    const copia = () => JSON.parse(JSON.stringify(original));
    out.articulos = original.articulos.length;
    out.tipos = { nombre: original.articulos.filter(a => a.isNombre).length, valor: original.articulos.filter(a => a.isValor).length };
    out.valida = ctrl.isEvaluacionValid(copia());
    // Caso inválido: borrar el nombre en inglés del primer criterio.
    const mala = copia();
    const fila = mala.articulos.find(a => a.isNombre);
    if (fila) { fila.criterios[0].nombre.en = ''; out.invalida = ctrl.isEvaluacionValid(mala); }
    // Armado del guardado: el servicio está bloqueado, solo se captura el body.
    if (out.valida) ctrl.guardarEvaluacion(copia());
    await new Promise(r => setTimeout(r, 3000));
    return out;`);
  console.log('matrizarticulos', JSON.stringify({ ...out, bloqueadas: bloqueadas.map(b => ({ url: b.url.slice(-40), articulos: b.body?.articulos?.length, tipos: b.body?.tipoClasificaciones?.length })) }));
  expect(out.articulos).toBeGreaterThan(0);
  expect(out.valida).toBe(true);
  if (out.tipos.nombre) {
    expect(out.invalida).toBe(false);
    expect(out.errores.join(' ')).toMatch(/Ingrese un nombre en inglés/);
  }
  expect(bloqueadas.length).toBe(1);
  expect(bloqueadas[0].url).toMatch(/articulos_save_evaluaciones$/);
  expect(bloqueadas[0].body.avenidaId).toBe(filtro.avenidaId);
});
