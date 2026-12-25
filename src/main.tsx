import React from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

function App() {
  return <main className="glass">
    <header className="titlebar"><span>TutorPoint</span></header>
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
