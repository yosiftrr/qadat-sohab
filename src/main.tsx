import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { GAME_NAME } from "./config";

document.title = GAME_NAME;
createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
