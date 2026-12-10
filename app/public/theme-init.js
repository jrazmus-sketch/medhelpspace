(function () {
  try {
    // Public pages are locked to dark; only /app and /admin honor the stored
    // preference. Keep this rule in sync with src/lib/theme-scope.ts.
    var p = window.location.pathname;
    var unlocked =
      p === "/app" ||
      p.indexOf("/app/") === 0 ||
      p === "/admin" ||
      p.indexOf("/admin/") === 0 ||
      p.indexOf("/clinact/") === 0;

    var r;
    if (!unlocked) {
      r = "dark";
    } else {
      var t = localStorage.getItem("mhs-theme") || "system";
      r =
        t === "system"
          ? window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light"
          : t;
    }
    // Content preview frame (/app/previa-conteudo?tema=claro|escuro): the admin's choice above the frame, applied
    // without reading or saving the stored preference (keep in sync with theme-provider.tsx).
    if (p.indexOf("/app/previa-conteudo/") === 0) {
      var f = new URLSearchParams(window.location.search).get("tema");
      if (f === "claro") r = "light";
      else if (f === "escuro") r = "dark";
    }
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.classList.add(r);
  } catch (e) {}
})();
