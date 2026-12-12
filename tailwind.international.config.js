module.exports = {
  content: ['./views/international-*.ejs'],
  theme: {
    extend: {
      colors: {
        primary: '#003527', 'primary-container': '#064e3b', 'on-primary': '#ffffff',
        'on-surface': '#191c1e', 'on-surface-variant': '#404944',
        'outline-variant': '#bfc9c3', error: '#ba1a1a',
        surface: '#f7f9fb', 'surface-container': '#eceef0',
        'surface-container-low': '#f2f4f6', 'surface-container-lowest': '#ffffff',
        secondary: '#2f6388', 'secondary-container': '#a3d4ff',
        'on-secondary-container': '#275c81', background: '#f7f9fb'
      },
      spacing: { 'margin-desktop': '64px' },
      fontFamily: { 'body-md': ['Inter', 'sans-serif'], 'headline-md': ['Montserrat', 'sans-serif'], 'display-lg': ['Montserrat', 'sans-serif'] },
      fontSize: { 'body-md': ['16px', '24px'], 'headline-md': ['24px', '32px'], 'display-lg': ['48px', '56px'], 'label-md': ['14px', '20px'], 'label-sm': ['12px', '16px'] }
    }
  },
  plugins: [require('@tailwindcss/forms')]
};
