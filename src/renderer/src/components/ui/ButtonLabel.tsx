import type { ReactNode } from 'react'

/**
 * A button's text trimmed to its capitals and baseline, so centring it centres the letters
 * whatever the font's ascent and descent.
 */
export const ButtonLabel = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <span className="block [text-box:trim-both_cap_alphabetic]">{children}</span>
)
