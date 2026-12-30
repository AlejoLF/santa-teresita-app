/** Lo mismo que `jsx-runtime.ts`, para `next dev`. */
import * as dev from 'react/jsx-dev-runtime';
import { conIconos } from './jsx-runtime';

export { Fragment, type JSX } from './jsx-runtime';

type JsxDev = (tipo: unknown, props: Record<string, unknown>, ...resto: unknown[]) => unknown;

export const jsxDEV: JsxDev = (tipo, props, ...resto) =>
  (dev as unknown as { jsxDEV: JsxDev }).jsxDEV(tipo, conIconos(tipo, props), ...resto);
