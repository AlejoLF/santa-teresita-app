import plugin from 'tailwindcss/plugin';

/**
 * Los colores del programa, en claro y en oscuro.
 *
 * Cada tono tiene UN valor en claro y TRES en oscuro, porque el mismo nombre se
 * usa para cosas distintas: `text-teresita-700` es letra (en oscuro tiene que ser
 * clara) y `bg-teresita-700` es un botón con letra blanca (en oscuro tiene que
 * seguir siendo oscuro). Así las pantallas usan las clases de siempre y no hace
 * falta escribir `dark:` en ningún lado.
 *
 *            [ claro,     oscuro: letra, fondo,     borde ]
 */
type Tono = [claro: string, letra: string, fondo: string, borde: string];

const FAMILIAS: Record<string, Record<number, Tono>> = {
  // Verde Teresita — la marca y el área PEDIDOS.
  teresita: {
    50: ['#eff8f3', '#effaf4', '#14241d', '#1d3329'],
    100: ['#d9efe3', '#d9f3e5', '#19332a', '#24473a'],
    200: ['#b5dfc8', '#c2ebd5', '#1f4234', '#2b5746'],
    300: ['#7fc5a0', '#a5dfc1', '#285642', '#356f57'],
    500: ['#2b8f65', '#58c795', '#2b8f65', '#3da678'],
    700: ['#17684a', '#72d6a7', '#1b7753', '#3c9a74'],
    800: ['#11543b', '#93e2bd', '#1f845c', '#4cae86'],
    900: ['#0c3f2c', '#b9eed4', '#238f65', '#58c795'],
  },
  // Neutros. `cream` son fondos y bordes; `ink`, letras.
  cream: {
    50: ['#fbfbf9', '#f7f8f8', '#1b2023', '#20262a'],
    100: ['#f5f5f2', '#eef0f1', '#20262a', '#252c30'],
    200: ['#ebebe6', '#dfe3e5', '#283034', '#293135'],
    300: ['#dcdcd6', '#ccd2d5', '#343d42', '#343d42'],
  },
  ink: {
    900: ['#14181a', '#f2f5f6', '#3b454b', '#8b959b'],
    800: ['#23292c', '#e4e9eb', '#364046', '#7a848a'],
    700: ['#343c40', '#d3dade', '#323b40', '#6b757b'],
    600: ['#4a5358', '#b9c2c7', '#2d3539', '#5c666c'],
    500: ['#59636a', '#9da8ae', '#283034', '#505a60'],
    400: ['#646f76', '#8f9aa1', '#242b2f', '#465056'],
    300: ['#66717a', '#87929a', '#20262a', '#3e484d'],
  },
  // Azul acero — el área ADMIN.
  steel: {
    50: ['#f3f6f9', '#f1f6fa', '#151b20', '#1f272d'],
    100: ['#e3ebf2', '#dde8f1', '#1f2a33', '#26323b'],
    200: ['#d0dce6', '#c8d8e5', '#293742', '#2a353d'],
    300: ['#a5b9c9', '#aec4d5', '#364856', '#3d4e5b'],
    500: ['#55758e', '#8fb0c9', '#48667d', '#5d7f98'],
    600: ['#416079', '#9dbdd5', '#3f5d75', '#6388a4'],
    700: ['#2f4d66', '#abcae1', '#36566f', '#6c93b0'],
    900: ['#1b3243', '#d3e4f1', '#41657f', '#8fb0c9'],
  },
  // Madera — el área ENCARGOS.
  wood: {
    50: ['#fbf6f1', '#fbf4ed', '#1c1713', '#2a221b'],
    100: ['#f4e7da', '#f3e4d5', '#2d231b', '#392c22'],
    200: ['#e6cfb8', '#e9d2bb', '#3d2f24', '#453528'],
    300: ['#d0ab88', '#dcbb99', '#523e2e', '#5b4634'],
    500: ['#a3693e', '#d49a6c', '#96613a', '#a8744b'],
    600: ['#875230', '#dda87d', '#875433', '#b07d54'],
    700: ['#6b4026', '#e6b892', '#7a4b2d', '#b98a63'],
    900: ['#3d2415', '#f2d9c2', '#8c5836', '#d49a6c'],
  },
  // Avisos. 600 = letra, borde y botón; 100 = fondo suave.
  pomodoro: {
    50: ['#fef4f3', '#fdeceb', '#281818', '#3a2020'],
    100: ['#fde6e4', '#fbd9d7', '#391d1d', '#4b2625'],
    200: ['#f9cbc8', '#f7c3c0', '#4c2625', '#5f302f'],
    500: ['#e0453f', '#ff8f88', '#c93d38', '#d9544e'],
    600: ['#c42b26', '#ff9790', '#bb342f', '#cf4d47'],
    700: ['#9f201c', '#ffb3ae', '#a52c28', '#e0645e'],
  },
  basil: {
    50: ['#f0faf3', '#e9f8ee', '#15251b', '#1f3527'],
    100: ['#dcf5e4', '#d3f2de', '#193323', '#23462f'],
    600: ['#147539', '#5fd48a', '#1d7f42', '#2f9e58'],
    700: ['#11652f', '#8ae3aa', '#1f8a48', '#46b36e'],
  },
  saffron: {
    50: ['#fff7ef', '#fdf0e4', '#271c13', '#38281a'],
    100: ['#ffecd9', '#fce2ca', '#38261a', '#4a3221'],
    200: ['#fdd5b0', '#f9cfa9', '#4a3120', '#5c3e28'],
    300: ['#f9b67c', '#f6bb88', '#613f27', '#744c30'],
    600: ['#b1460a', '#ff9f62', '#b94f14', '#cc6529'],
    700: ['#983b07', '#ffb98a', '#a84611', '#de7a3f'],
  },
  // La cinta del logo.
  celeste: {
    500: ['#7ba0c9', '#8fb4dc', '#7ba0c9', '#7ba0c9'],
  },
  ocean: {
    100: ['#dcecfb', '#cfe5fa', '#172b3b', '#21394c'],
    600: ['#0a68a8', '#73bdf2', '#17699f', '#2f83bb'],
  },
};

/** Fondos con nombre propio: [claro, oscuro]. */
const FONDOS: Record<string, [string, string]> = {
  app: ['#fafaf8', '#101416'],
  'app-vendedor': ['#f6f7f4', '#101416'],
  'app-encargos': ['#fbf7f2', '#14110e'],
  'app-admin': ['#f3f6f9', '#0f1418'],
  card: ['#ffffff', '#191f23'],
  elevated: ['#ffffff', '#1f262b'],
  sunken: ['#f7f7f4', '#13181b'],
};

const rgb = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
const CANALES = ['letra', 'fondo', 'borde'] as const;
type Canal = (typeof CANALES)[number];

const claro: Record<string, string> = {};
const oscuro: Record<string, string> = {};
for (const [familia, tonos] of Object.entries(FAMILIAS)) {
  for (const [n, valores] of Object.entries(tonos)) {
    CANALES.forEach((canal, i) => {
      claro[`--${canal}-${familia}-${n}`] = rgb(valores[0]);
      oscuro[`--${canal}-${familia}-${n}`] = rgb(valores[i + 1]!);
    });
  }
}
for (const [nombre, [c, o]] of Object.entries(FONDOS)) {
  claro[`--fondo-surface-${nombre}`] = rgb(c);
  oscuro[`--fondo-surface-${nombre}`] = rgb(o);
}

const usar = (variable: string) => `rgb(var(--${variable}) / <alpha-value>)`;

/** Las clases de color de Tailwind (`text-`, `bg-`, `border-`) para cada uso. */
export function coloresPara(canal: Canal) {
  const familias = Object.fromEntries(
    Object.entries(FAMILIAS).map(([f, tonos]) => [
      f,
      Object.fromEntries(Object.keys(tonos).map((n) => [n, usar(`${canal}-${f}-${n}`)])),
    ]),
  );
  return {
    ...familias,
    surface: Object.fromEntries(Object.keys(FONDOS).map((n) => [n, usar(`fondo-surface-${n}`)])),
    // `bg-white` es «una tarjeta»: en oscuro deja de ser blanca. La letra blanca
    // va siempre sobre un color, así que esa no cambia.
    ...(canal === 'fondo' && { white: usar('fondo-surface-card') }),
  };
}

export const variablesDeColor = plugin(({ addBase }) => {
  addBase({
    ':root': claro,
    // Lo que se imprime sale siempre en claro.
    '@media screen': { ':root[data-tema="oscuro"]': { colorScheme: 'dark', ...oscuro } },
  });
});
