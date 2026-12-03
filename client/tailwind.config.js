// Tailwind config — Setu design tokens, black / cream / signal-red theme (matches the website at "/").
//
// The app's screens were written for a light theme, so the token *names* keep their old roles:
//   cream   = the page background     (now black)
//   surface = cards and panels        (now near-black)
//   ink     = primary text            (now cream)
//   muted   = secondary text
//   brand   = the accent              (now signal red)
//   white   = "panel" — every bg-white card and every text-white label sitting on the red accent
//             becomes near-black, which keeps contrast right without touching each screen.
//   slate   = inverted grey ramp: 50/100 are dark hover/fill shades, 200/300 are borders,
//             400–600 are readable secondary text, 700–900 are near-cream.

const colors = {
  cream: '#000000',
  surface: '#0E0E0D',
  brand: '#FF4D2E',
  brandDark: '#E23E21',
  'brand-dark': '#E23E21', // context.md name for brandDark
  ink: '#DCDBCE',
  muted: '#A8A79D',
  ok: '#34D399',
  warn: '#FBBF24',
  bad: '#F87171',
  ai: '#A78BFA',
  white: '#0E0E0D',
  black: '#000000',
  slate: {
    50: '#141413',
    100: '#1C1C1A',
    200: '#2A2A27',
    300: '#3A3A36',
    400: '#85847B',
    500: '#9A998F',
    600: '#B0AFA5',
    700: '#C4C3B8',
    800: '#D0CFC3',
    900: '#DCDBCE',
  },
}

module.exports = {
  content: [
    './index.html',
    './src/**/*.{js,jsx,ts,tsx}',
  ],
  theme: {
    extend: {
      colors,
      fontFamily: {
        // Work Sans is the product font (same as the website); Cutive Mono for small captions.
        sans: ['"Work Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        inter: ['"Work Sans"', 'sans-serif'], // legacy name kept so old class names still resolve
        // font-mono stays a compact code font (URLs, ids); the typewriter face is only for captions.
        caption: ['"Cutive Mono"', '"Courier New"', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 0 rgb(255 255 255 / 0.02)',
        pop: '0 24px 48px -12px rgb(0 0 0 / 0.8), 0 0 0 1px rgb(255 255 255 / 0.04)',
      },
    },
  },
  plugins: [],
}
