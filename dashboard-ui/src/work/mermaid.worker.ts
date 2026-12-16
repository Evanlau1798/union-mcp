import { render } from 'pele';

self.onmessage = ({ data }: MessageEvent<string>) => {
  try {
    const { svg, width, height } = render(data, {
      images:false, links:false, limit:6000, maxEdges:100, outputLimit:400000,
    });
    // Only an inert image may leave this worker. Never mount the SVG in the chat DOM.
    if (width > 0 && height > 0 && width <= 4096 && height <= 4096 && width*height <= 8_000_000) {
      self.postMessage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
      return;
    }
  } catch { /* Unsupported or over-budget diagrams fall back to their code fence. */ }
  self.postMessage(null);
};
