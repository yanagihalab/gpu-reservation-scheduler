(() => {
  const key = "h100-scheduler-theme";
  const choices = ["system", "light", "dark"];
  const deviceDark = window.matchMedia("(prefers-color-scheme: dark)");
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const pageColors = { light: "#f5f6fa", dark: "#0c0d11" };
  let preference;
  let options = [];

  function applyTheme(choice) {
    preference = choices.includes(choice) ? choice : "system";
    const theme = preference === "system" ? (deviceDark.matches ? "dark" : "light") : preference;
    document.documentElement.dataset.theme = theme;
    themeColor.content = pageColors[theme];
    for (const option of options) {
      option.setAttribute("aria-pressed", String(option.dataset.themeChoice === preference));
    }
  }

  try {
    preference = window.localStorage.getItem(key);
  } catch {
    // The current page can still change theme when storage is disabled.
  }
  applyTheme(preference);

  deviceDark.addEventListener("change", () => {
    if (preference === "system") applyTheme(preference);
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) applyTheme(event.newValue);
  });

  document.addEventListener("DOMContentLoaded", () => {
    const picker = document.querySelector(".theme-picker");
    const trigger = picker.querySelector("summary");
    options = picker.querySelectorAll("[data-theme-choice]");
    applyTheme(preference);
    picker.hidden = false;

    for (const option of options) {
      option.addEventListener("click", () => {
        applyTheme(option.dataset.themeChoice);
        try {
          window.localStorage.setItem(key, preference);
        } catch {
          // Keep the chosen theme on this page even if it cannot be saved.
        }
        picker.open = false;
        trigger.focus();
      });
    }

    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && picker.open) {
        event.preventDefault();
        picker.open = false;
        trigger.focus();
      }
    });
    picker.addEventListener("focusout", (event) => {
      if (!picker.contains(event.relatedTarget)) picker.open = false;
    });
    document.addEventListener("pointerdown", (event) => {
      if (!picker.contains(event.target)) picker.open = false;
    });
  }, { once: true });
})();
