declare module "markdown-it-task-lists";
declare module "markdown-it-mark";
declare module "markdown-it-sub";
declare module "markdown-it-sup";
declare module "markdown-it-footnote";
declare module "markdown-it-emoji" {
  import type MarkdownIt from "markdown-it";
  export const full: MarkdownIt.PluginWithOptions<Record<string, unknown>>;
  export const light: MarkdownIt.PluginWithOptions<Record<string, unknown>>;
  export const bare: MarkdownIt.PluginWithOptions<Record<string, unknown>>;
}
declare module "markdown-it-emoji/lib/data/full.mjs" {
  const emojiDefs: Record<string, string>;
  export default emojiDefs;
}
declare module "markdown-it-texmath" {
  import type MarkdownIt from "markdown-it";
  const texmath: MarkdownIt.PluginWithOptions<{
    engine?: unknown;
    delimiters?: string | string[];
    katexOptions?: Record<string, unknown>;
  }>;
  export default texmath;
}
