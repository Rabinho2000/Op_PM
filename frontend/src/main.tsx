import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { ThemeProvider } from "./theme/ThemeContext";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/archivo/600.css";
import "@fontsource/archivo/700.css";
import "@fontsource/archivo/800.css";
import "@fontsource/public-sans/400.css";
import "@fontsource/public-sans/500.css";
import "@fontsource/public-sans/600.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "./styles/app.css";
import "./styles/palettes.css";
import "./styles/layouts.css";
import { ensureMsalReady } from "./auth/msal";
import { initAppearance } from "./theme/appearance";

initAppearance();

// ensureMsalReady() inicializa o MSAL e, se a app acabou de voltar de um
// loginRedirect, troca o código de autorização por tokens (PKCE) e marca
// a conta como ativa — tudo isto tem de acontecer antes da primeira
// renderização, para que App.tsx já veja a sessão (real ou de
// desenvolvimento) corretamente no primeiro render.
ensureMsalReady()
  .catch((err) => {
    // Falha a inicializar o MSAL (ex. configuração inválida) não deve
    // impedir a app de arrancar — o login de desenvolvimento (quando
    // ligado) e o ecrã de login continuam a funcionar; só o login real
    // Microsoft fica indisponível, com o erro visível na consola.
    console.error("Falha ao inicializar MSAL:", err);
  })
  .finally(() => {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <ThemeProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ThemeProvider>
      </React.StrictMode>
    );
  });
