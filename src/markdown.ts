import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * Agent Markdown as safe HTML. Beyond DOMPurify's defaults, replies may not contain ids or names (they could stand in
 * for the page's own controls), forms or form controls, or styles. Task list check boxes stay.
 */
export function safeHtml(markdown: string) {
  return DOMPurify.sanitize(marked.parse(markdown, { async: false }) as string, {
    FORBID_ATTR: ["id", "name", "style", "for", "form"],
    FORBID_TAGS: ["form", "button", "textarea", "select", "style"],
    ALLOW_DATA_ATTR: false,
  });
}
