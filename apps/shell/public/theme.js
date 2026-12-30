// Light, dark or the system's choice, before anything is painted.
(function () {
  var stored = null;
  try { stored = localStorage.getItem("naelao_theme"); } catch (e) { /* private mode */ }
  var dark = stored === "dark" || (stored !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-th", dark ? "dark" : "light");
})();
