import { useMediaQuery } from '@astryxdesign/core/hooks'

// Matches the breakpoint in index.css.
export const useCompact = () => useMediaQuery('(max-width: 900px)', false)
