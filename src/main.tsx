import React from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./style.css";
import { startHeaderDrag } from "./header-drag";

const appWindow = getCurrentWindow();
const edges = ["North", "NorthEast", "East", "SouthEast", "South", "SouthWest", "West", "NorthWest"] as const;

function App() {
  return <main className="glass">
    {edges.map(edge => <div key={edge} className={`resize resize-${edge}`} onMouseDown={event => { if (event.button === 0) void appWindow.startResizeDragging(edge); }} />)}
    <header className="titlebar" onMouseDown={event => startHeaderDrag(event, () => void appWindow.startDragging())}><span>TutorPoint</span><div className="window-controls"><button aria-label="Minimize" onClick={() => void appWindow.minimize()}>−</button><button aria-label="Close" onClick={() => void appWindow.close()}>×</button></div></header>
    <h1>What do you need help with?</h1>
    <section className="prompt" aria-label="Task prompt">
      <textarea aria-label="Describe your task" placeholder="Describe what you'd like to do..." disabled />
      <button className="send" aria-label="Send task" disabled>→</button>
    </section>
    <section className="guidance" aria-label="Guidance">
      <span>Guidance will appear here</span>
      <div className="steps" aria-label="Step controls">
        <button disabled aria-label="Previous step">←</button><button disabled aria-label="Next step">→</button><button disabled>Done</button>
      </div>
    </section>
    <nav className="footer" aria-label="Projects and settings">
      <button disabled>▱ &nbsp; Projects</button><button disabled>⚙ &nbsp; Settings</button><button disabled>＋ &nbsp; New Project</button>
    </nav>
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
