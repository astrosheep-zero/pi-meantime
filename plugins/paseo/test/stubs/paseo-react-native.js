// Build-time stub for @getpaseo/plugin/client/react-native: the published
// package ships an empty module; the host app injects the real runtime.
// Used by tests and the local preview only.
import React from "react";
export { ScrollView } from "react-native";
export function Icon({ name, size = 10, color = "#888" }) {
  const up = name === "ChevronUp";
  return React.createElement("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", style: { flexShrink: 0 } },
    React.createElement("polyline", { points: up ? "18 15 12 9 6 15" : "6 9 12 15 18 9" }));
}
export function Modal() { return null; }
Modal.Content = function ModalContent() { return null; };
export async function copyText() {}
