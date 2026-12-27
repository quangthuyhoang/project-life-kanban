// Card notes (Markdown, possibly written by someone else or by Claude) to safe HTML.
import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

const SAFE_LINK = /^(?:https?:|mailto:)/i

// Raw HTML stays off: it shows as text.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
// Loading a remote image would tell its sender the card was opened.
markdown.disable('image')
markdown.validateLink = (url) => SAFE_LINK.test(url.trim())

// A private instance, so the hook affects nothing else.
const purifier = DOMPurify(window)
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A') return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer')
})

/** The second line of defence, should the Markdown renderer ever let something through. */
export function sanitizeHtml(html: string): string {
  return purifier.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style'],
    ALLOWED_URI_REGEXP: SAFE_LINK,
    // Not a link: without this the pattern above strips an ordered list's first number.
    ADD_URI_SAFE_ATTR: ['start'],
  })
}

export function renderNotes(source: string): string {
  return sanitizeHtml(markdown.render(source))
}
