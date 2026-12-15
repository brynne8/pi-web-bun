const icons = {
  model: { size: 17, stroke: 1.8, d: "M12 2 21 7v10l-9 5-9-5V7Z M3.5 7.3 12 12l8.5-4.7 M12 12v9.5" },
  attachment: { size: 17, stroke: 1.8, d: "M20 11 11 20a5.66 5.66 0 0 1-8-8l9-9a4 4 0 0 1 5.7 5.7l-9 9a2.25 2.25 0 0 1-3.2-3.2l8-8" },
  skills: { size: 17, stroke: 1.8, d: "M2 7 12 2l10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5" },
  send: { size: 18, stroke: 2.2, d: "M12 20V4 M5 11l7-7 7 7" },
  controls: { size: 17, stroke: 1.8, d: "M3 7h3m5 0h10M3 17h10m5 0h3 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0" },
  changes: { size: 17, stroke: 1.8, d: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2Z M8 9h8m-4-3v6m-4 4h8" },
  close: { size: 15, stroke: 1.8, d: "M5 5l14 14M5 19 19 5" },
  copy: { size: 15, stroke: 1.8, d: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2 M4 15q-1 0-1-2V5q0-2 2-2h8q2 0 2 2" },
  compact: { size: 17, stroke: 1.8, d: "M4 11h16M4 14h16 M12 2v6m-3-3 3 3 3-3 M12 22v-5m-3 3 3-3 3 3" },
  terminal: { size: 17, stroke: 1.8, d: "m4 5 7 7-7 7m9 0h7" },
  branches: { size: 16, stroke: 1.8, d: "M6 3v12M18 9a9 9 0 0 1-9 9M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0" },
  tools: { size: 16, stroke: 1.8, d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z" },
  external: { size: 14, stroke: 1.8, d: "M5 19 19 5M6 5h13v13" },
  history: { size: 16, stroke: 1.8, d: "M3 5v6h6M3 11a9 9 0 1 1 2 7M12 7v5l3 2" },
  system: { size: 16, stroke: 1.8, d: "M14 3H5v18h14V8zM14 3v6h5M8 13h8m-8 4h5" },
  title: { size: 16, stroke: 1.8, d: "m3 18 12-12 3 3L6 21zM12 9l3 3M5 3v4M3 5h4M18 14v6m-3-3h6M20 2v2" },
  refresh: { size: 16, stroke: 1.8, d: "M20 4v6h-6M4 20v-6h6M20 10A8.25 8.25 0 0 0 5 7M4 14a8.25 8.25 0 0 0 15 3" },
};

type ActionIconProps = {
  name: keyof typeof icons;
  className?: string;
  color?: string;
  size?: number;
  strokeWidth?: number;
};

export function ActionIcon({ name, className, color, size, strokeWidth }: ActionIconProps) {
  const icon = icons[name];
  return (
    <svg
      width={size ?? icon.size} height={size ?? icon.size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? icon.stroke}
      strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"
      className={className} style={{ flexShrink: 0, color }}
    >
      {/* new_design.css sets a width directly on SVG shapes. */}
      <path d={icon.d} style={{ strokeWidth: "inherit" }} />
    </svg>
  );
}
