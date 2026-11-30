import { test, expect } from '../../../lib/fixtures';

// analyticsshellplugin es un plugin del shell (sin tile). El sitio de Work Zone de QA NO lo tiene
// configurado como plugin (verificado 24/11), así que se carga a mano desde el html5-repo dentro
// de una app: crea el componente, pide PERFIL_UNICO/configs y, si viene un id, carga Google Tag Manager.
// Marca de la versión de HU3 (1.8.19-QA, minificada): `Date.now()` en lugar de `new Date().getTime()`.
test('analyticsshellplugin carga, lee su configuración y carga GTM @analyticsshellplugin', async ({ as, openApp }) => {
  const page = await as('admin');
  const frame = await openApp(page, 'comites');
  const config: number[] = [];
  page.on('response', r => { if (r.url().includes('analyticsshellplugin/PERFIL_UNICO/configs')) config.push(r.status()); });

  const out = await frame.evaluate(async () => {
    const sap = (window as any).sap;
    const url = '/clasificacion-docente.analyticsshellplugin';
    const r = await fetch(url + '/Component-preload.js');
    const src = r.ok ? await r.text() : '';
    let creado = '';
    try {
      creado = (await sap.ui.core.Component.create({ name: 'analyticsshellplugin', url, manifest: true })).getMetadata().getName();
    } catch (e: any) { creado = 'error: ' + e.message; }
    for (let i = 0; i < 20 && !document.querySelector('script[src*="gtm.js"]'); i++) await new Promise(res => setTimeout(res, 500));
    return {
      creado,
      versionNueva: src.includes('Date.now()') && !src.includes('new Date().getTime()'),
      diagnostico: src.includes('registrarDiagnosticoNavegacion'),
      gtm: !!document.querySelector('script[src*="gtm.js"]'),
      gtmSrc: (document.querySelector('script[src*="gtm.js"]') as any)?.src || '',
      nsIframe: !!document.querySelector('iframe[src*="ns.html"]'),
    };
  });
  console.log('analyticsshellplugin', JSON.stringify({ ...out, config }));
  expect(out.creado).toBe('analyticsshellplugin.Component');
  expect(config).toContain(200);
  expect(out.versionNueva).toBe(true);
  expect(out.gtm).toBe(true);
  // 1.8.22-QA: arreglo del ícono institucional (ya en PRD 1.8.16), sin iframe ns.html.
  expect(out.nsIframe).toBe(false);
  expect(out.diagnostico).toBe(true);
});
