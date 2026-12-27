// Runs before the page draws, so a saved light or dark choice doesn't flash
// the other one first. No choice saved: follow the system.
try {
  const saved = localStorage.getItem("ownshelf-theme");
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
} catch {
  // storage blocked: follow the system
}
