// Only the tokens the vendored Axolotl components read; src/style.css gives them values.
export default {
  content: ['./index.html', './src/**/*.{vue,ts,css}'],
  theme: {
    extend: {
      colors: {
        'surface-1': 'var(--surface-1)',
        'surface-2': 'var(--surface-2)',
        'surface-3': 'var(--surface-3)',
        'surface-4': 'var(--surface-4)',
        'surface-5': 'var(--surface-5)',
        brand: {
          DEFAULT: 'var(--color-brand)',
          highlight: 'var(--color-brand-highlight)',
          shadow: 'var(--color-brand-shadow)',
          inverted: 'var(--color-accent-contrast)',
        },
      },
    },
  },
}
