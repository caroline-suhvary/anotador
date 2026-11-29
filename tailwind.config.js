/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{ts,js,html}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        slate: {
          950: '#0b1120',
          900: '#0f172a',
          800: '#1e293b',
          700: '#334155',
          600: '#475569',
          400: '#94a3b8',
          100: '#f1f5f9',
          50: '#f8fafc',
        },
        mint: {
          500: '#10b981',
          600: '#059669',
          400: '#34d399',
          300: '#6ee7b7',
        }
      }
    },
  },
  plugins: [],
}
