import type { Transition } from "framer-motion";

/**
 * Primary Craft physical spring curve (AGENTS.md & spec Section 4.2):
 * stiffness: 350, damping: 30, mass: 0.8
 */
export const CRAFT_SPRING: Transition = {
  type: "spring",
  stiffness: 350,
  damping: 30,
  mass: 0.8,
};

/**
 * Snappy spring for pill indicators, active highlights, and micro-controls.
 */
export const CRAFT_SNAPPY_SPRING: Transition = {
  type: "spring",
  stiffness: 440,
  damping: 34,
  mass: 0.65,
};

/**
 * Gentle spring for card hover elevation and subtle canvas transitions.
 */
export const CRAFT_GENTLE_SPRING: Transition = {
  type: "spring",
  stiffness: 300,
  damping: 28,
  mass: 0.85,
};
