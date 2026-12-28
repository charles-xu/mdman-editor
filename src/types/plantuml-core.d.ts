declare module '@plantuml/core/plantuml.js' {
  export interface PlantumlRenderOptions {
    dark?: boolean;
    maxSvgSize?: number;
  }
  export function renderToString(
    lines: string[],
    onSuccess: (svg: string) => void,
    onError: (message: string) => void,
    options?: PlantumlRenderOptions,
  ): void;
  export function render(lines: string[], targetId: string, options?: PlantumlRenderOptions): void;
}

declare module '@plantuml/core/themes.js';
