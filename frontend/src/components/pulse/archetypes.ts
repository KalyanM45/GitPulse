import type { PulseArchetype } from "@/lib/types";

/** How each archetype looks: a title, a one-line tagline and its two colours.
 * The backend picks the archetype and writes the reason from the user's figures. */
export const ARCHETYPES: Record<PulseArchetype, { title: string; tagline: string; from: string; to: string }> = {
  marathoner: { title: "The Marathoner", tagline: "Long streaks, no days off.", from: "#f97316", to: "#ef4444" },
  metronome: { title: "The Metronome", tagline: "Steady, every single week.", from: "#6366f1", to: "#22d3ee" },
  weekend_builder: { title: "The Weekend Builder", tagline: "Side projects come alive on Saturdays.", from: "#a855f7", to: "#ec4899" },
  collaborator: { title: "The Collaborator", tagline: "Better code, built together.", from: "#14b8a6", to: "#22c55e" },
  star_magnet: { title: "The Star Magnet", tagline: "People keep starring what you ship.", from: "#eab308", to: "#f97316" },
  crowd_puller: { title: "The Crowd Puller", tagline: "Your repositories draw a crowd.", from: "#38bdf8", to: "#6366f1" },
  connector: { title: "The Connector", tagline: "Your network grew all year.", from: "#ec4899", to: "#8b5cf6" },
  builder: { title: "The Builder", tagline: "Always starting something new.", from: "#22c55e", to: "#14b8a6" },
  spark: { title: "The Spark", tagline: "Every big year starts somewhere.", from: "#818cf8", to: "#c084fc" },
};

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
