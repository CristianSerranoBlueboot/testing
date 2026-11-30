import type { Frame, Page } from '@playwright/test';
import { dismissDialogs } from '../../../../lib/fixtures';

type OpenApp = (page: Page, app: string, hash?: string) => Promise<Frame>;

/**
 * Abre una postulación por ID en la app Postulaciones y espera a que el modelo global la
 * tenga cargada. Si el usuario tiene varios roles, elige `role` en el diálogo «Cambiar rol».
 */
export async function abrirPostulacion(
  page: Page, openApp: OpenApp, id: number, opts: { role?: string; admin?: boolean } = {},
): Promise<Frame> {
  const frame = await openApp(page, 'postulaciones', `${opts.admin ? '?modo=admin' : ''}&/postulacion/${id}`);
  await esperarCarga(frame, id);

  // La app abre con el rol que elige SP_ENTITY_CLASIF_POSTL_ROL y no muestra el diálogo
  // sola: si el rol no es el pedido, se cambia con el botón «Rol (…)» como un usuario.
  if (opts.role) {
    const rolActual = await frame.evaluate(() => (window as any).sap.ui.getCore().getModel().getProperty('/user/role'));
    if (rolActual !== opts.role) {
      const btnId = await frame.evaluate(() => {
        const reg = (window as any).sap.ui.core.Element.registry;
        const b = reg.filter((el: any) => el.getIcon && el.getIcon() === 'sap-icon://role' && el.getVisible() && el.getDomRef())[0];
        return b ? b.getId() : null;
      });
      if (!btnId) throw new Error(`#${id}: abrió como "${rolActual}" y no hay botón para cambiar a "${opts.role}"`);
      // firePress: el clic real sobre el footer queda colgado en el iframe de Work Zone.
      await frame.evaluate(id => { (window as any).sap.ui.getCore().byId(id).firePress(); }, btnId);
      await frame.locator('[id="setRoleDialog"]').waitFor({ state: 'visible', timeout: 15_000 });
      const ofrecidos = await frame.evaluate(() =>
        (window as any).sap.ui.getCore().byId('setRoleDialogSelectRol').getItems().map((i: any) => i.getKey()));
      if (!ofrecidos.includes(opts.role)) {
        throw new Error(`#${id}: abrió como "${rolActual}" y el selector no ofrece "${opts.role}" (ofrece: ${ofrecidos.join(', ')})`);
      }
      await frame.evaluate(role => {
        const core = (window as any).sap.ui.getCore();
        core.byId('setRoleDialogSelectRol').setSelectedKey(role);
        core.byId('setRoleDialogConfirm').firePress();
      }, opts.role);
      await frame.waitForFunction(role =>
        (window as any).sap.ui.getCore().getModel().getProperty('/user/role') === role, opts.role, { timeout: 30_000 });
      await esperarCarga(frame, id);
    }
  }

  await dismissDialogs(frame);
  return frame;
}

async function esperarCarga(frame: Frame, id: number): Promise<void> {
  await frame.evaluate(() => { (window as any).__idleDesde = 0; });
  await frame.waitForFunction(id => {
    const m = (window as any).sap?.ui?.getCore?.().getModel?.();
    return m && m.getProperty('/postulacion/id') === id && m.getProperty('/postulacion/currentStep') > 0;
  }, id, { timeout: 60_000 });
  // loadExpediente es asíncrono y completa currentStep/clarificación después: esperar a que
  // la app no tenga llamadas al backend pendientes (jQuery.ajax) durante 1 s. No sirve
  // `networkidle`: el shell de Work Zone hace polling y nunca queda quieto.
  await frame.waitForFunction(() => {
    const w = window as any;
    if (!w.jQuery || w.jQuery.active > 0) { w.__idleDesde = 0; return false; }
    w.__idleDesde = w.__idleDesde || Date.now();
    return Date.now() - w.__idleDesde > 1000;
  }, null, { timeout: 60_000, polling: 250 });
}

/** Estado del modelo relevante para diagnosticar un fallo. */
export function estado(frame: Frame) {
  return frame.evaluate(() => {
    const m = (window as any).sap.ui.getCore().getModel();
    return {
      rol: m.getProperty('/user/role'),
      estadoClarif: m.getProperty('/postulacion/clarificacion/estado'),
      vencida: m.getProperty('/postulacion/clarificacion/vencida'),
      currentStep: m.getProperty('/postulacion/currentStep'),
      resultadosPublicados: m.getProperty('/resultadosPublicados'),
      evaluacionSubcomite: m.getProperty('/postulacion/evaluacionSubcomite'),
    };
  });
}

export const boton = {
  ver: (f: Frame) => f.getByRole('button', { name: 'Ver respuesta clarif.' }),
  responder: (f: Frame) => f.getByRole('button', { name: 'Responder clarif.' }),
};

export const dialogo = (f: Frame) => f.locator('.sapMDialog[id$="dialogResponderClarificacion"]');
