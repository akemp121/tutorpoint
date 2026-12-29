import { Effect, type Effects } from "@tauri-apps/api/window";

export type GlassStyle = "acrylic" | "layered" | "mica";

export const glassOptions: { value: GlassStyle; label: string }[] = [
  { value: "acrylic", label: "Native Acrylic" },
  { value: "layered", label: "Layered tint (no blur)" },
  { value: "mica", label: "Windows Mica" },
];

export async function applyGlassStyle(window: { clearEffects(): Promise<void>; setEffects(effects: Effects): Promise<void> }, style: GlassStyle) {
  // Clear the previous material first: Windows uses different native APIs for Acrylic and Mica.
  await window.clearEffects();
  if (style !== "layered") await window.setEffects({ effects: [style === "mica" ? Effect.Mica : Effect.Acrylic] });
}
