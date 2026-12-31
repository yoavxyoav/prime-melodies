(async () => {
  const status = document.getElementById("status");
  const fragment = location.hash.slice(1);
  if (!fragment) return;
  history.replaceState(null, "", location.pathname);
  if (fragment === "expired") {
    status.textContent = "Your guest access has ended. Ask for a new link to play again.";
    return;
  }

  const invitation = Object.fromEntries(new URLSearchParams(fragment));
  status.textContent = "Opening the synth…";
  try {
    const response = await fetch(location.pathname, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(invitation),
    });
    if (!response.ok) {
      status.textContent = response.status === 410
        ? "This guest link has expired. Ask for a new one."
        : "This guest link couldn’t be opened. Check that you have the complete link.";
      return;
    }
    const { expiresAt } = await response.json();
    try { localStorage.setItem("prime-melodies-guest:deadline", String(expiresAt)); } catch { /* Storage disabled. */ }
    location.replace("/guest/");
  } catch {
    status.textContent = "Couldn’t connect. Reopen the link to try again.";
  }
})();
