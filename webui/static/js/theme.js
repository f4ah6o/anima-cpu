// Before anything is drawn: the chosen brightness, so that the page never flashes in the other one.
try {
  const theme = JSON.parse(localStorage.getItem('anima.theme'));
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
} catch { /* the system's choice */ }
