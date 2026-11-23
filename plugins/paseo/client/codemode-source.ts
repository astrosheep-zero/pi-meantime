import { parser } from "@lezer/javascript";
import { js_beautify } from "js-beautify/js/lib/beautify.js";

// Timeline rows render on the UI thread. Keep the extra formatting pass bounded.
export function formatCodemodeSource(code: string, compact: boolean): string {
  const source = code.replace(/\r?\n$/, "");
  if (source.length > 16_000) return source;

  try {
    // CodeMode scripts are async function bodies; Lezer also accepts top-level await/return.
    const cursor = parser.parse(source).cursor();
    do {
      if (cursor.type.isError) return source;
    } while (cursor.next());
    return js_beautify(source, { indent_size: 2, wrap_line_length: compact ? 48 : 88 });
  } catch {
    return source;
  }
}
