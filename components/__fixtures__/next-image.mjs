// Stands in for next/image so jiti can resolve it: `next` is not installed
// (only `vinext` is) and ChatWindow imports the Image component for its logo.
// A plain <img> renders the same src/width/height/alt/className as next/image does
// in a static render; the optimization path that only runs in a browser is not reached.
import { createElement } from "react";

export default function Image({ src, width, height, alt, className, ...rest }) {
  return createElement("img", { src, width, height, alt, className, ...rest });
}
