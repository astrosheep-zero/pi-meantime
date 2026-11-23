declare module "js-beautify/js/lib/beautify.js" {
  export function js_beautify(code: string, options: { indent_size: number; wrap_line_length: number }): string;
}
