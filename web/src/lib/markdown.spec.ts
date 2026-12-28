// Tests that card notes can't run anything or link anywhere unexpected.
import { describe, expect, it } from 'vitest'
import { renderNotes, sanitizeHtml } from '@/lib/markdown'

function parse(html: string): HTMLDivElement {
  const element = document.createElement('div')
  element.innerHTML = html
  return element
}

describe('renderNotes', () => {
  it('renders Markdown with links that open safely', () => {
    const view = parse(renderNotes('**bold** [site](https://example.com) a@b.co'))
    expect(view.querySelector('strong')?.textContent).toBe('bold')
    const links = [...view.querySelectorAll('a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com',
      'mailto:a@b.co',
    ])
    for (const link of links) {
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
      expect(link.getAttribute('target')).toBe('_blank')
    }
  })

  it('keeps the number an ordered list starts at', () => {
    expect(parse(renderNotes('3. three\n4. four')).querySelector('ol')?.getAttribute('start')).toBe(
      '3',
    )
  })

  it('shows raw HTML as text', () => {
    const view = parse(renderNotes('<b>x</b> <script>alert(1)</script> <img src=x onerror=a()>'))
    expect(view.querySelector('b, script, img')).toBeNull()
    expect(view.textContent).toContain('<script>alert(1)</script>')
  })

  it.each([
    '[a](javascript:alert(1))',
    '[a](JaVaScRiPt:alert(1))',
    '[a](data:text/html,x)',
    '[a](ftp://example.com)',
    '[a](/relative)',
    '<javascript:alert(1)>',
  ])('makes no link of %s', (source) => {
    expect(parse(renderNotes(source)).querySelector('a')).toBeNull()
  })

  it('loads no remote image', () => {
    expect(
      parse(renderNotes('![t](https://example.com/pixel.png)')).querySelector('img'),
    ).toBeNull()
  })
})

describe('sanitizeHtml', () => {
  it('strips scripts, handlers, images and unsafe links whatever produced them', () => {
    const view = parse(
      sanitizeHtml(
        '<p onclick="a()">x</p><script>a()</script><img src=x onerror=a()>' +
          '<a href="javascript:a()">j</a><a href="ftp://x">f</a><style>p{}</style>',
      ),
    )
    expect(view.querySelector('script, img, style, [onclick]')).toBeNull()
    expect(view.querySelectorAll('a[href]')).toHaveLength(0)
  })
})
