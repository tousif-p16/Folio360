// Apply saved theme immediately before first paint without inline script execution
(function () {
  try {
    var saved = localStorage.getItem('f360_theme');
    var theme =
      saved === 'dark' || saved === 'light'
        ? saved
        : saved === 'system' &&
            window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'light');
  }
})();
