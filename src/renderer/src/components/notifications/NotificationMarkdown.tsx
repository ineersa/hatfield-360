import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        // The window never navigates: only a web page opens, in the browser.
        event.preventDefault()
        if (href !== undefined && /^https?:\/\//i.test(href))
          window.desktop
            .openWebLink(href)
            .catch((error: unknown) => console.error('Opening the link failed:', error))
      }}
    >
      {children}
    </a>
  ),
  // Images aren't loaded (remote ones could track the reader); their description stands in.
  img: ({ alt }) => <span className="markdown-image">[{alt || 'image'}]</span>
}

/** Links shown as their text only: nothing written in the text can be opened from it. */
const INERT: Components = { ...COMPONENTS, a: ({ children }) => <span>{children}</span> }

/**
 * An agent's reply in a notification, as Markdown without raw HTML. `inertLinks` for text whose
 * links aren't followed from the app (a release's notes): the page offers its own verified link.
 */
export function NotificationMarkdown({
  text,
  inertLinks = false
}: {
  text: string
  inertLinks?: boolean
}): React.JSX.Element {
  return (
    <div className="markdown-preview notification-markdown">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={inertLinks ? INERT : COMPONENTS}>
        {text}
      </Markdown>
    </div>
  )
}
