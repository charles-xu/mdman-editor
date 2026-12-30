/** Export dialog bridge: every decision is forwarded to the extension host. */
import type { ExportDialogAction } from '../shared/protocol';
import type { ExportDialogBridge } from './exportDialog';

export interface ExportWiring {
  send(action: ExportDialogAction): void;
  bridge: ExportDialogBridge;
}

export function createExportWiring(post: (message: unknown) => void): ExportWiring {
  const send = (action: ExportDialogAction): void => {
    post({ type: 'export.dialog', ...action });
  };
  const bridge: ExportDialogBridge = {
    browse: () => send({ action: 'browse' }),
    newTemplate: () => send({ action: 'newTemplate' }),
    newTemplatePick: () => send({ action: 'newTemplatePick' }),
    newTemplateCreate: (name, sourcePath, scope) =>
      send({ action: 'newTemplateCreate', name, sourcePath, scope }),
    newTemplateBack: () => send({ action: 'newTemplateBack' }),
    abort: () => send({ action: 'abort' }),
    deleteTemplate: key => send({ action: 'deleteTemplate', key }),
    submit: values => send({ action: 'submit', values }),
    cancel: () => send({ action: 'cancel' }),
  };
  return { send, bridge };
}
