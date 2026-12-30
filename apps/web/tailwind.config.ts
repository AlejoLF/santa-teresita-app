import type { Config } from 'tailwindcss';
import { coloresPara, variablesDeColor } from './src/tema/colores';

/**
 * Design tokens de Santa Teresita Pastas.
 * Los colores (claro y oscuro) viven en src/tema/colores.ts. SPEC §7.2.
 */
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-tema="oscuro"]'],
  theme: {
    extend: {
      colors: coloresPara('letra'),
      backgroundColor: coloresPara('fondo'),
      gradientColorStops: coloresPara('fondo'),
      borderColor: coloresPara('borde'),
      divideColor: coloresPara('borde'),
      ringColor: coloresPara('borde'),
      fontFamily: {
        display: ['var(--font-display)', 'serif'],
        body: ['var(--font-body)', 'sans-serif'],
        // Los números van con la misma letra que el resto (alineados en columna);
        // la letra de máquina queda para <pre> y <code>. Ver globals.css.
        mono: ['var(--font-num)', 'sans-serif'],
      },
      fontSize: {
        // Subido (antes 11px / 12px) — la encargada se quejaba de que cuesta leer.
        '2xs': ['12px', '17px'],
        xs: ['13px', '19px'],
        sm: ['15px', '21px'],
        base: ['16px', '24px'],
        md: ['18px', '26px'],
        lg: ['22px', '30px'],
        xl: ['28px', '36px'],
        '2xl': ['36px', '44px'],
        '3xl': ['48px', '56px'],
        '4xl': ['60px', '68px'],
      },
      spacing: {
        '4.5': '18px',
      },
      height: {
        // Barra de solapas ADMIN/PEDIDOS/ENCARGOS.
        solapas: 'var(--solapas-h)',
        // Viewport menos la barra de solapas — para las pantallas full-screen
        // del vendedor (cargar pedido, cobro), que no scrollean.
        'pantalla-solapas': 'calc(100vh - var(--solapas-h))',
      },
      inset: {
        solapas: 'var(--solapas-h)',
      },
      minHeight: {
        'pantalla-solapas': 'calc(100vh - var(--solapas-h))',
      },
      borderRadius: {
        sm: '6px',
        md: '10px',
        lg: '14px',
        xl: '18px',
        '2xl': '24px',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
        xl: 'var(--shadow-xl)',
        modal: 'var(--shadow-modal)',
        focus: 'var(--shadow-focus-ring)',
      },
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        spring: 'var(--ease-spring)',
      },
      transitionDuration: {
        instant: '80ms',
        fast: '150ms',
        base: '250ms',
        slow: '400ms',
      },
    },
  },
  plugins: [variablesDeColor],
};

export default config;
