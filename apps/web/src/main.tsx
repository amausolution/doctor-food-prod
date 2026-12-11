import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/fredoka/500.css";
import "@fontsource/fredoka/600.css";
import "@fontsource/fredoka/700.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import { loadRemoteConfig, remoteConfig } from "./remote";

void loadRemoteConfig().then(() => {
  // ancienne adresse « /gestion » enregistrée : on la convertit en « /#/gestion »
  if (remoteConfig() && location.pathname !== "/" && !location.hash) history.replaceState(null, "", `/#${location.pathname}${location.search}`);
  createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
  );
});
